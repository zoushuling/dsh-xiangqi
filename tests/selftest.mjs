/**
 * dsh-xiangqi 综合自测（自包含检查 + 纯规则 + 条件隔离 + 人设桥接 + 机机编排器 + HTTP 路由）。
 * 运行：node tests/selftest.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { apply, inject, name } from '../index.js';
import { applyMoveToGame, buildBoardPayload, createInitialGame, Eng, listLegalMoves } from '../lib/rules.js';
import { MatchStore } from '../lib/store.js';
import { XiangqiOrchestrator } from '../lib/orchestrator.js';
import { PersonaBridge } from '../lib/persona-bridge.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-xiangqi-test-'));

let pass = 0;
let fail = 0;
async function check(label, fn) {
  try {
    await fn();
    pass++;
    console.log('  PASS ' + label);
  } catch (err) {
    fail++;
    console.error('  FAIL ' + label + ' -> ' + (err?.stack || err?.message || err));
  }
}

// ── 构造模拟 DSH 宿主环境（含官方 connection.fetch.register 契约校验）────
const toolsReg = new Map();
const commandsReg = new Map();
const fetchRoutes = new Map();
let promptContextEntry = null;

const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/;
const VALID_FETCH_METHODS = new Set(['GET', 'HEAD', 'POST']);
function assertDshFetchRoute(route) {
  assert.ok(route && typeof route.path === 'string' && route.path.startsWith('/api/'), `route.path must start with /api/: ${route?.path}`);
  const endpoint = route.path.slice('/api/'.length);
  const segs = endpoint.split('/');
  assert.ok(
    segs.every((s) => s !== '' && s !== '.' && s !== '..' && ENDPOINT_SEGMENT_PATTERN.test(s)),
    `invalid route segments: ${route.path}`,
  );
  assert.ok(Array.isArray(route.methods) && route.methods.length > 0, `route.methods required: ${route.path}`);
  assert.equal(new Set(route.methods).size, route.methods.length, `duplicate methods: ${route.path}`);
  assert.ok(route.methods.every((m) => VALID_FETCH_METHODS.has(m)), `unsupported method on ${route.path}: ${route.methods}`);
  assert.ok(route.requestBody === 'buffered' || route.requestBody === 'streaming', `invalid requestBody on ${route.path}`);
  assert.equal(typeof route.fetch, 'function', `route.fetch must be function on ${route.path}`);
  assert.equal(fetchRoutes.has(route.path), false, `duplicate route path: ${route.path}`);
}

// 模拟 dsh-soul-md settings 命名空间
const settingsStore = {
  'soul-md': {
    revision: 1,
    value: {
      cards: { 测试自定义人设: '# 自定义\n测试' },
      cardCovers: {},
      active: '',
      sessions: {},
      memory: { disabledCards: [] },
    },
  },
};

let forceSettingsConflictCount = 0;
const mockSettings = {
  describe() {
    return Object.entries(settingsStore).map(([ns, item]) => ({
      ns,
      revision: item.revision,
      value: item.value,
    }));
  },
  async update(ns, nextVal, expectedRev) {
    if (forceSettingsConflictCount > 0) {
      forceSettingsConflictCount -= 1;
      throw new Error('SETTINGS_CONFLICT');
    }
    const cur = settingsStore[ns];
    if (!cur) throw new Error('missing ns ' + ns);
    if (expectedRev !== undefined && cur.revision !== expectedRev) {
      throw new Error('SETTINGS_CONFLICT');
    }
    cur.value = nextVal;
    cur.revision += 1;
  },
};

const sessionPresets = new Map();
const mockAgentPresets = {
  presetForSession(session) {
    return sessionPresets.get(session?.id) || 'standard';
  },
};

// 模拟 sessionController（用于人机唤醒、模型选择、工作区、游标与机机对战测试）
let sessionCounter = 0;
const mockSessions = new Map();
const selectedModelsLog = [];
const createdWorkspaceLog = [];
const waitAfterSeqLog = [];
const cancelledLog = [];
let nextTurnBehavior = null;
const mockSessionController = {
  async modelCatalog() {
    return {
      default: { provider: 'opencode-go', model: 'DeepSeek-V4.1-Flash', reasoningEffort: 'medium' },
      routableProviders: ['opencode-go'],
      groups: [
        {
          id: 'opencode-go',
          name: 'OpenCode Go',
          models: [
            {
              id: 'DeepSeek-V4.1-Flash',
              name: 'DeepSeek V4.1 Flash',
              reasoning: {
                defaultEffort: 'medium',
                efforts: [
                  { id: 'low', name: '低', description: '快速响应' },
                  { id: 'medium', name: '中' },
                  { id: 'high', name: '高', description: '深度推理' },
                ],
              },
            },
            { id: 'DeepSeek-V3.2', name: 'DeepSeek V3.2' },
          ],
        },
      ],
      failures: [],
    };
  },
  async selectModel({ sessionId, provider, model, reasoningEffort }) {
    selectedModelsLog.push({ sessionId, provider, model, reasoningEffort });
    return {
      selected: {
        provider,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
    };
  },
  async create(opts = {}) {
    sessionCounter += 1;
    const sid = `mock-session-${sessionCounter}`;
    createdWorkspaceLog.push({ sid, workspaceId: opts.workspaceId || null, cwd: opts.cwd || null });
    mockSessions.set(sid, {
      sessionId: sid,
      updatedAt: Date.now(),
      running: false,
      blank: true,
      cursor: 0,
      projections: { values: { title: sid, agentPreset: opts.agentPreset || 'standard' } },
      queue: [],
    });
    if (opts.agentPreset) sessionPresets.set(sid, opts.agentPreset);
    return { sessionId: sid };
  },
  async rename({ sessionId, title }) {
    const s = mockSessions.get(sessionId);
    if (s) s.projections.values.title = title;
  },
  async list() {
    return { items: [...mockSessions.values()] };
  },
  async state({ sessionId }) {
    const s = mockSessions.get(sessionId);
    return { cursor: s ? s.cursor : 0, active: true, running: false, queue: [], pendingInput: [] };
  },
  async prompt({ sessionId, content }) {
    const s = mockSessions.get(sessionId);
    if (s) s.queue.push(content);
  },
  async wait({ sessionId, afterSeq }) {
    waitAfterSeqLog.push({ sessionId, afterSeq });
    if (typeof nextTurnBehavior === 'function') {
      return await nextTurnBehavior(sessionId, afterSeq);
    }
    return { reason: 'idle', state: { cursor: (afterSeq || 0) + 1 }, output: { records: [] } };
  },
  cancel({ sessionId }) {
    cancelledLog.push(sessionId);
    return { accepted: true };
  },
};

const mockWorkspaceRegistry = {
  list() {
    return [
      { id: 'ws-chess', title: 'AI对话象棋', path: 'D:/工作表/网页小游戏/AI对话象棋' },
      { id: 'ws-other', title: '其他项目', path: 'D:/other' },
    ];
  },
};

const services = {
  settings: mockSettings,
  agentPresets: mockAgentPresets,
  sessionController: mockSessionController,
  workspaceRegistry: mockWorkspaceRegistry,
};

const mockCtx = {
  tools: {
    register(def, options) {
      toolsReg.set(def.name, { def, options });
      return () => toolsReg.delete(def.name);
    },
  },
  commands: {
    register(def) {
      commandsReg.set(def.name, def);
      return () => commandsReg.delete(def.name);
    },
  },
  connection: {
    fetch: {
      register(route) {
        assertDshFetchRoute(route);
        fetchRoutes.set(route.path, route);
        return async () => {
          fetchRoutes.delete(route.path);
        };
      },
    },
  },
  inject(deps, callback) {
    if (Array.isArray(deps) && deps.includes('connection')) {
      callback(mockCtx);
    }
    return () => {};
  },
  systemPrompt: {
    getContextOrder: () => 200,
    context(entry) {
      promptContextEntry = entry;
      return () => {
        promptContextEntry = null;
      };
    },
  },
  reflect: {
    get(svc) {
      return services[svc] || null;
    },
  },
  logger: { warn: () => {}, info: () => {} },
};

apply(mockCtx, { dataDir: tmpDir });

const callTool = async (toolName, args, sessionId = 'human-s1') => {
  const entry = toolsReg.get(toolName);
  assert.ok(entry, `tool ${toolName} should exist`);
  const exec = { agent: { session: { id: sessionId } } };
  const val = await entry.def.execute(args, exec);
  return { val, text: entry.def.output.render(args, val).map((x) => x.text).join('\n') };
};

const httpInvoke = async (method, reqPath, body = null, signal = undefined) => {
  const url = new URL(reqPath, 'http://dsh.internal');
  const entry = fetchRoutes.get(url.pathname);
  if (!entry || !entry.methods.includes(method)) {
    return { status: 404, body: { ok: false, error: `未知接口 ${method} ${url.pathname}` } };
  }
  const init = {
    method,
    headers: body !== null ? { 'content-type': 'application/json' } : {},
    ...(body !== null && method !== 'GET' && method !== 'HEAD' ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  };
  const response = await entry.fetch(new Request(url.href, init));
  const ctype = response.headers.get('content-type') || '';
  if (ctype.includes('text/event-stream')) {
    return { status: response.status, headers: response.headers, response };
  }
  const raw = await response.text();
  try {
    return { status: response.status, headers: response.headers, body: raw ? JSON.parse(raw) : null };
  } catch {
    return { status: response.status, headers: response.headers, body: raw };
  }
};

console.log('=== dsh-xiangqi selftest ===');

await check('插件元数据与依赖声明正确（Desktop 不强依赖 webServer）', async () => {
  assert.equal(name, 'dsh-xiangqi');
  assert.deepEqual(inject, ['tools', 'commands', 'systemPrompt']);
  assert.equal(inject.includes('webServer'), false, '不得强依赖 webServer 以兼容 Desktop Electron');
  assert.equal(toolsReg.size, 7);
  assert.ok(commandsReg.has('xiangqi'));
  assert.equal(fetchRoutes.size, 17, '应注册 17 条精确 Fetch 路由');
  assert.ok(fetchRoutes.has('/api/dsh-xiangqi/events'));
  assert.ok(fetchRoutes.has('/api/dsh-xiangqi/state'));
  assert.ok(fetchRoutes.has('/api/dsh-xiangqi/match/move'));
  assert.ok(fetchRoutes.has('/api/dsh-xiangqi/ai-match/control'));
});

await check('DSH 添加插件安装器与多语言详情元数据校验', async () => {
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@zoushuling/dsh-xiangqi', '包名应为作用域包 @zoushuling/dsh-xiangqi');
  assert.equal(pkg.private, false);
  assert.equal(pkg.publishConfig?.access, 'public');
  assert.equal(pkg.dsh?.manifestVersion, 1);
  assert.ok(pkg.dsh?.bundle?.patch && fs.existsSync(path.join(pkgRoot, pkg.dsh.bundle.patch)));
  const patchSrc = fs.readFileSync(path.join(pkgRoot, pkg.dsh.bundle.patch), 'utf8');
  assert.ok(patchSrc.includes("name: '@zoushuling/dsh-xiangqi'"), 'cordis.patch.yml 应引用 @zoushuling/dsh-xiangqi');
  assert.ok(pkg.icon && fs.existsSync(path.join(pkgRoot, pkg.icon)));
  assert.ok(fs.statSync(path.join(pkgRoot, pkg.icon)).size <= 256 * 1024);

  const filesSet = new Set(pkg.files || []);
  for (const locName of ['en.json', 'zh.json']) {
    const loc = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale', locName), 'utf8'));
    assert.ok(loc.meta?.title && loc.meta?.description, `locale/${locName} 缺少 title/description`);
    assert.ok(typeof loc.meta?.detail === 'string' && /\.md$/i.test(loc.meta.detail), `locale/${locName} meta.detail 必须是 Markdown`);
    assert.ok(fs.existsSync(path.join(pkgRoot, loc.meta.detail)), `${loc.meta.detail} 不存在`);
    assert.ok(filesSet.has(loc.meta.detail), `${loc.meta.detail} 必须包含在 package.json files 中`);
  }

  for (const banned of ['prepare', 'postinstall', 'preinstall', 'install']) {
    assert.equal(Boolean(pkg.scripts?.[banned]), false, `不应声明需要审批的生命周期脚本: ${banned}`);
  }

  const clientSrc = fs.readFileSync(path.join(pkgRoot, 'client', 'client.js'), 'utf8');
  assert.ok(clientSrc.includes("id: '@zoushuling/dsh-xiangqi'"), 'client.js 模块加载 ID 应与包名一致');
  assert.ok(clientSrc.includes("const API = 'api/dsh-xiangqi';"), 'client.js 应使用文档相对 API 路径');
  assert.ok(clientSrc.includes('__DSH_TRANSPORT__'), 'client.js 应兼容 Desktop __DSH_TRANSPORT__.fetch');

  // 如果本机装有 semver（DSH 环境），额外校验 engines.dsh 兼容范围
  const req = createRequire(import.meta.url);
  let semver = null;
  try {
    semver = req('C:/Users/24706/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/semver');
  } catch {
    /* CI 无全局 DSH，跳过 */
  }
  if (semver) {
    for (const v of ['0.2.0-rc.2', '0.2.1-rc.5', '0.2.2-rc.5', '0.2.2', '0.3.0', '0.4.0-rc.1', '0.4.0']) {
      assert.equal(semver.satisfies(v, pkg.engines.dsh, { includePrerelease: true }), true, `engines.dsh 应兼容 ${v}`);
    }
    assert.equal(semver.satisfies('0.2.2-rc.5', pkg.engines.dsh), true, 'strict semver 也应兼容 0.2.2-rc.5');
    assert.equal(semver.satisfies('0.2.2', pkg.engines.dsh), true, 'strict semver 也应兼容 0.2.2');
    assert.equal(semver.satisfies('0.4.0-rc.1', pkg.engines.dsh), true, 'strict semver 也应兼容 0.4.0-rc.1');
    assert.equal(semver.satisfies('0.4.0', pkg.engines.dsh), true, 'strict semver 也应兼容 0.4.0');
  }
});

await check('SSE /events 流式推送：ready 帧、match-updated 帧与 Abort 干净清理', async () => {
  const abortCtrl = new AbortController();
  const sseRes = await httpInvoke('GET', '/api/dsh-xiangqi/events', null, abortCtrl.signal);
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
  const reader = sseRes.response.body.getReader();
  const decoder = new TextDecoder();

  const first = await reader.read();
  assert.equal(first.done, false);
  const firstText = decoder.decode(first.value);
  assert.ok(firstText.includes('event: ready'), `应收到 ready 帧，实际: ${firstText}`);

  await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    sessionId: 'sse-test-s1',
    agentColor: 'black',
    notifyAgent: false,
  });
  const second = await reader.read();
  assert.equal(second.done, false);
  const secondText = decoder.decode(second.value);
  assert.ok(secondText.includes('event: match-updated'), `应收到 match-updated 帧，实际: ${secondText}`);

  abortCtrl.abort();
  const afterAbort = await reader.read();
  assert.equal(afterAbort.done, true, 'abort 后 SSE 流应立即关闭');
});

await check('独立自包含检查：rules.js 与 persona-bridge.js 不含 ../../js/ 跨仓依赖', async () => {
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rulesSrc = fs.readFileSync(path.join(pkgRoot, 'lib', 'rules.js'), 'utf8');
  const personaSrc = fs.readFileSync(path.join(pkgRoot, 'lib', 'persona-bridge.js'), 'utf8');
  assert.equal(/\.\.\/\.\.\/js\//.test(rulesSrc), false, 'rules.js 不应跨目录依赖 ../../js/');
  assert.equal(/\.\.\/\.\.\/js\//.test(personaSrc), false, 'persona-bridge.js 不应跨目录依赖 ../../js/');
  assert.ok(fs.existsSync(path.join(pkgRoot, 'lib', 'engine.js')));
  assert.ok(fs.existsSync(path.join(pkgRoot, 'lib', 'personas.js')));
});

await check('绝不注册 xiangqi_candidates 且无引擎评分字段', async () => {
  assert.equal(toolsReg.has('xiangqi_candidates'), false);
  const { text } = await callTool('xiangqi_new_game', { agent_color: 'black' }, 's-check-no-eval');
  assert.equal(/局面评估|评分/.test(text), false);
});

await check('条件隔离：普通编码会话不可见，xiangqi preset 与已绑定会话可见', async () => {
  const defEntry = toolsReg.get('xiangqi_move');
  const when = defEntry.options.when;
  sessionPresets.set('coding-session', 'standard');
  assert.equal(when({ agent: { session: { id: 'coding-session' } } }), false);

  sessionPresets.set('chess-preset-session', 'xiangqi');
  assert.equal(when({ agent: { session: { id: 'chess-preset-session' } } }), true);

  // s-check-no-eval 已通过 new_game 绑定，即使 preset 不是 xiangqi 也可见
  assert.equal(when({ agent: { session: { id: 's-check-no-eval' } } }), true);
});

await check('普通未绑定会话的 systemPrompt.context 返回空串保护 KV cache', async () => {
  const txt = promptContextEntry.text({ agent: { session: { id: 'coding-session' } } });
  assert.equal(txt, '');
});

await check('xiangqi_legal_moves 列出纯规则着法（支持过滤）', async () => {
  const all = await callTool('xiangqi_legal_moves', {}, 's-check-no-eval');
  assert.ok(all.text.includes('共 44 步合法着法'));
  const cannonOnly = await callTool('xiangqi_legal_moves', { from: 'h7' }, 's-check-no-eval');
  assert.ok(cannonOnly.text.includes('炮二平五(h7e7)'));
  assert.equal(/评分/.test(cannonOnly.text), false);
});

await check('中文记谱走子、全角容错与非法走法拒绝', async () => {
  const m1 = await callTool('xiangqi_move', { move: '炮二平五' }, 's-check-no-eval');
  assert.ok(m1.text.includes('红方落子：炮二平五（h7e7）'));
  await assert.rejects(() => callTool('xiangqi_move', { move: '炮九平一' }, 's-check-no-eval'), /不合法/);
  const m2 = await callTool('xiangqi_move', { move: '马８进７' }, 's-check-no-eval');
  assert.ok(m2.text.includes('黑方落子：马8进7'));
});

await check('悔棋限次与认输、PGN 导出正常', async () => {
  const u1 = await callTool('xiangqi_undo', { steps: 1 }, 's-check-no-eval');
  assert.ok(u1.text.includes('已回退 1 步'));
  const r1 = await callTool('xiangqi_resign', { winner: 'player', reason: '单测认输' }, 's-check-no-eval');
  assert.ok(r1.text.includes('单测认输'));
  const cmdExp = await commandsReg.get('xiangqi').handler({
    agent: { session: { id: 's-check-no-eval' } },
    rawInput: 'export',
  });
  assert.equal(cmdExp.kind, 'success');
  assert.ok(cmdExp.text.includes('1. 红 炮二平五'));
});

await check('buildBoardPayload 输出完整 10x9 棋盘与 legalByFrom', async () => {
  const g = await callTool('xiangqi_new_game', { agent_color: 'black' }, 's-payload');
  assert.ok(g.text.includes('已开新局'));
  const stateResp = await httpInvoke('GET', '/api/dsh-xiangqi/state?sessionId=s-payload');
  assert.equal(stateResp.status, 200);
  assert.equal(stateResp.body.currentMatch.boardState.board.length, 10);
  assert.equal(stateResp.body.currentMatch.boardState.board[0].length, 9);
  assert.ok(stateResp.body.currentMatch.boardState.legalByFrom.h7.length > 0);
});

await check('dsh-soul-md 人设桥接：一键导入 7 套人设并绑定会话', async () => {
  const before = await httpInvoke('GET', '/api/dsh-xiangqi/personas');
  assert.equal(before.body.provider.provider, 'dsh-soul-md');
  assert.equal(before.body.provider.available, true);

  const seed = await httpInvoke('POST', '/api/dsh-xiangqi/personas/seed', {});
  assert.equal(seed.status, 200);
  assert.equal(seed.body.seeded.ok, true);
  assert.equal(seed.body.seeded.added.length, 7);
  // 原自定义卡应被保留
  assert.ok(settingsStore['soul-md'].value.cards['测试自定义人设']);
  // 幂等再导一次 added 为 0
  const seed2 = await httpInvoke('POST', '/api/dsh-xiangqi/personas/seed', {});
  assert.equal(seed2.body.seeded.added.length, 0);

  // 通过 HTTP 新建人机局并绑定小魅人设
  const created = await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    createNewSession: true,
    agentColor: 'black',
    personaId: 'mesugaki',
    notifyAgent: false,
  });
  assert.equal(created.status, 200);
  assert.equal(sessionPresets.get(created.body.sessionId), 'xiangqi');
  assert.equal(settingsStore['soul-md'].value.sessions[created.body.sessionId], '🤭 小魅');
});

await check('HTTP 点选走子：写入状态并正确拒绝非法走法', async () => {
  const created = await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    sessionId: 'ui-click-s1',
    agentColor: 'black',
    personaId: 'street_king',
    notifyAgent: true,
  });
  const mid = created.body.match.id;
  const mv = await httpInvoke('POST', '/api/dsh-xiangqi/match/move', { matchId: mid, move: 'h7e7' });
  assert.equal(mv.status, 200);
  assert.equal(mv.body.match.plyCount, 1);
  assert.equal(mv.body.agentNotified, true);
});

await check('机机对战编排器：交替落子、非本方回合拒走、连续不出招判负', async () => {
  let turns = 0;
  nextTurnBehavior = async (sid) => {
    turns += 1;
    // 第 1 手红方正常调用 xiangqi_move；第 2 手验证黑方不能走两次，且之后故意不落子触发判负
    if (turns === 1) {
      await callTool('xiangqi_move', { move: '炮二平五' }, sid);
      return {
        reason: 'idle',
        output: {
          records: [
            { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '看我当头炮！' }] } } } },
          ],
        },
      };
    }
    return {
      reason: 'idle',
      output: {
        records: [
          { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '我忘了调工具…' }] } } } },
        ],
      },
    };
  };

  const started = await httpInvoke('POST', '/api/dsh-xiangqi/ai-match/start', {
    red: { createNew: true, personaId: 'street_king' },
    black: { createNew: true, personaId: 'old_gentle' },
    turnTimeoutMs: 15000,
    maxMisses: 2,
    moveDelayMs: 200,
  });
  assert.equal(started.status, 200);
  const matchId = started.body.match.id;
  const redSid = started.body.match.seats.red.sessionId;
  const blackSid = started.body.match.seats.black.sessionId;
  assert.notEqual(redSid, blackSid);

  // 等待循环走完（1 步红 + 2 次黑方漏走判负）
  let finalMatch = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const detail = await httpInvoke('GET', `/api/dsh-xiangqi/match?matchId=${encodeURIComponent(matchId)}`);
    if (detail.body.match.over) {
      finalMatch = detail.body.match;
      break;
    }
  }
  assert.ok(finalMatch, '机机对局应在连续未落子后自动判负终局');
  assert.equal(finalMatch.winner, 'r');
  assert.ok(finalMatch.chatter.some((c) => c.text.includes('当头炮')));
});

await check('机机对战：禁止非当前回合方强行调用 xiangqi_move', async () => {
  nextTurnBehavior = async () => new Promise((r) => setTimeout(() => r({ reason: 'idle', state: { cursor: 1 }, output: { records: [] } }), 3000));
  const started = await httpInvoke('POST', '/api/dsh-xiangqi/ai-match/start', {
    red: { createNew: true, personaId: 'street_king' },
    black: { createNew: true, personaId: 'old_gentle' },
    turnTimeoutMs: 15000,
    maxMisses: 2,
    moveDelayMs: 200,
  });
  const blackSid = started.body.match.seats.black.sessionId;
  const matchId = started.body.match.id;
  await assert.rejects(() => callTool('xiangqi_move', { move: '炮8平5' }, blackSid), /不是你的回合/);
  await httpInvoke('POST', '/api/dsh-xiangqi/ai-match/control', { matchId, action: 'stop' });
});

await check('模型目录、工作区归属与 sessionController.list(items) 正确对接', async () => {
  const modelsResp = await httpInvoke('GET', '/api/dsh-xiangqi/models');
  assert.equal(modelsResp.status, 200);
  assert.equal(modelsResp.body.options.length, 2);
  assert.equal(modelsResp.body.options[0].key, 'opencode-go::DeepSeek-V4.1-Flash');

  const wsResp = await httpInvoke('GET', '/api/dsh-xiangqi/workspaces');
  assert.equal(wsResp.status, 200);
  assert.equal(wsResp.body.defaultWorkspaceId, 'ws-chess');

  const sessResp = await httpInvoke('GET', '/api/dsh-xiangqi/sessions');
  assert.equal(sessResp.status, 200);
  assert.ok(sessResp.body.sessions.length >= 1, '应正确解析 sc.list() 返回的 items');

  selectedModelsLog.length = 0;
  createdWorkspaceLog.length = 0;
  const created = await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    createNewSession: true,
    agentColor: 'black',
    personaId: 'old_gentle',
    workspaceId: 'ws-other',
    modelSelection: 'opencode-go::DeepSeek-V3.2',
    notifyAgent: false,
  });
  assert.equal(created.status, 200);
  assert.equal(createdWorkspaceLog[0].workspaceId, 'ws-other');
  assert.equal(createdWorkspaceLog[0].cwd, null);
  assert.equal(selectedModelsLog[0].model, 'DeepSeek-V3.2');
  assert.equal(created.body.match.seats.black.modelLabel, 'DeepSeek-V3.2');
});

await check('机机对战游标增量拉取：两步各自独立发言不累积重复，且支持不同模型', async () => {
  waitAfterSeqLog.length = 0;
  let step = 0;
  nextTurnBehavior = async (sid) => {
    step += 1;
    const s = mockSessions.get(sid);
    if (step === 1) {
      await callTool('xiangqi_move', { move: '炮二平五' }, sid);
      s.cursor = 10;
      return {
        reason: 'idle',
        state: { cursor: 10 },
        output: {
          records: [
            { seq: 9, type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '红方第1手独立发言' }] } } } },
          ],
        },
      };
    }
    if (step === 2) {
      await callTool('xiangqi_move', { move: '马8进7' }, sid);
      s.cursor = 12;
      return {
        reason: 'idle',
        state: { cursor: 12 },
        output: {
          records: [
            { seq: 11, type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '黑方第2手独立发言' }] } } } },
          ],
        },
      };
    }
    if (step === 3) {
      await callTool('xiangqi_move', { move: '马二进三' }, sid);
      s.cursor = 20;
      return {
        reason: 'idle',
        state: { cursor: 20 },
        output: {
          records: [
            // 只返回第 3 手新增，验证 afterSeq 已推进到 10
            { seq: 19, type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '红方第3手独立发言' }] } } } },
          ],
        },
      };
    }
    return new Promise((r) => setTimeout(() => r({ reason: 'idle', state: { cursor: s?.cursor || 0 }, output: { records: [] } }), 4000));
  };

  const started = await httpInvoke('POST', '/api/dsh-xiangqi/ai-match/start', {
    workspaceId: 'ws-chess',
    red: { createNew: true, personaId: 'street_king', modelSelection: 'opencode-go::DeepSeek-V4.1-Flash' },
    black: { createNew: true, personaId: 'old_gentle', modelSelection: 'opencode-go::DeepSeek-V3.2' },
    turnTimeoutMs: 15000,
    maxMisses: 2,
    moveDelayMs: 100,
  });
  const matchId = started.body.match.id;
  assert.equal(started.body.match.seats.red.modelLabel, 'DeepSeek-V4.1-Flash');
  assert.equal(started.body.match.seats.black.modelLabel, 'DeepSeek-V3.2');

  let matchNow = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 120));
    const d = await httpInvoke('GET', `/api/dsh-xiangqi/match?matchId=${encodeURIComponent(matchId)}`);
    if (d.body.match.chatter.length >= 3) {
      matchNow = d.body.match;
      break;
    }
  }
  assert.ok(matchNow, '应采集到 3 条各自独立的发言');
  assert.equal(matchNow.chatter[0].text, '红方第1手独立发言');
  assert.equal(matchNow.chatter[1].text, '黑方第2手独立发言');
  assert.equal(matchNow.chatter[2].text, '红方第3手独立发言');
  assert.equal(matchNow.chatter[2].ply, 3);
  assert.equal(waitAfterSeqLog[2].afterSeq, 10, '第 3 手（红方第 2 轮）wait 的 afterSeq 必须推进到 10');

  // 验证 POST /match/delete 删除对局
  const del = await httpInvoke('POST', '/api/dsh-xiangqi/match/delete', { matchId });
  assert.equal(del.status, 200);
  assert.equal(del.body.ok, true);
  const afterDel = await httpInvoke('GET', `/api/dsh-xiangqi/match?matchId=${encodeURIComponent(matchId)}`);
  assert.equal(afterDel.status, 404);
});

await check('持久化文件无 UTF-8 BOM 且重启可恢复棋局', async () => {
  const file = path.join(tmpDir, 'matches.json');
  const buf = fs.readFileSync(file);
  assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, 'matches.json 不得包含 UTF-8 BOM');
  const parsed = JSON.parse(buf.toString('utf8'));
  assert.ok(Array.isArray(parsed.matches) && parsed.matches.length >= 2);
});

await check('关键Loop回归1：连续快速 store.save 不残留 .tmp 临时文件', async () => {
  const subDir = path.join(tmpDir, 'atomic-test');
  const store = new MatchStore(subDir);
  for (let i = 0; i < 20; i++) {
    store.preferences.defaultWorkspaceId = `ws-${i}`;
    store.save();
  }
  const files = fs.readdirSync(subDir);
  const leftovers = files.filter((f) => f.endsWith('.tmp'));
  assert.equal(leftovers.length, 0, '不应残留任何 .tmp 文件');
  assert.ok(files.includes('matches.json'));
});

await check('关键Loop回归2：rules 三次重复局面自动判和棋', async () => {
  const game = createInitialGame();
  const parsed = Eng.parseFEN('4k4/9/1n7/9/9/9/9/R8/9/3K5 w - - 0 1');
  game.board = parsed.board;
  game.turn = 'r';
  game.fen = Eng.toFEN(game.board, 'r');
  game.history = [];
  // 1st repeat cycle -> back to start fen (count=2)
  assert.equal(applyMoveToGame(game, 'a7a6').ok, true);
  assert.equal(applyMoveToGame(game, 'b2c4').ok, true);
  assert.equal(applyMoveToGame(game, 'a6a7').ok, true);
  assert.equal(applyMoveToGame(game, 'c4b2').ok, true);
  assert.equal(game.over, false);
  // 2nd repeat cycle -> back to start fen (count=3 -> draw!)
  assert.equal(applyMoveToGame(game, 'a7a6').ok, true);
  assert.equal(applyMoveToGame(game, 'b2c4').ok, true);
  assert.equal(applyMoveToGame(game, 'a6a7').ok, true);
  const finalStep = applyMoveToGame(game, 'c4b2');
  assert.equal(finalStep.ok, true);
  assert.equal(game.over, true);
  assert.equal(game.winner, 'draw');
  assert.equal(game.reason, '三次重复局面和棋');
});

await check('关键Loop回归3：SETTINGS_CONFLICT 自动重试成功', async () => {
  const store = new MatchStore(path.join(tmpDir, 'persona-retry'));
  const bridge = new PersonaBridge({ getSettings: () => services.settings, store });
  forceSettingsConflictCount = 2;
  const seedRes = await bridge.seedXiangqiPersonas({ overwrite: true });
  assert.equal(seedRes.ok, true);
  forceSettingsConflictCount = 1;
  const bindRes = await bridge.bindSessionPersona('retry-sid-1', 'street_king');
  assert.equal(bindRes.ok, true);
  assert.equal(bindRes.persona.id, 'street_king');
});

await check('关键Loop回归4：回合守卫阻止 UI 越权及 Agent 连走两步', async () => {
  const store = new MatchStore(path.join(tmpDir, 'turn-guard'));
  const orch = new XiangqiOrchestrator({
    store,
    personaBridge: new PersonaBridge({ getSettings: () => services.settings, store }),
    getService: (k) => services[k],
    logger: { warn: () => {}, info: () => {} },
  });
  const created = await orch.createHumanMatch({ sessionId: 'guard-h1', agentColor: 'black' });
  const matchId = created.match.id;
  // 轮到红方（人类），UI 可以落子
  const uiRed = await orch.makeMove({ matchId, move: 'h7e7', actor: 'ui' });
  assert.equal(uiRed.ok, true);
  // 现在轮到黑方（AI），UI 再强行落子应被拒绝
  const uiBlack = await orch.makeMove({ matchId, move: 'h0g2', actor: 'ui' });
  assert.equal(uiBlack.ok, false);
  assert.match(uiBlack.error, /等待 AI 落子/);
  // AI 自己落子（黑方）
  const aiBlack = await orch.makeMove({ matchId, move: 'h0g2', actor: 'agent', callerSessionId: 'guard-h1' });
  assert.equal(aiBlack.ok, true);
  // AI 刚落完自己的子，紧接着在 3s 内替红方玩家落子应被拦截
  const aiDouble = await orch.makeMove({ matchId, move: 'b9c7', actor: 'agent', callerSessionId: 'guard-h1' });
  assert.equal(aiDouble.ok, false);
  assert.match(aiDouble.error, /不要替玩家走子/);
  // 而 UI 人类玩家紧接着自己点击落子必须允许，并重置防连走标记
  const uiNext = await orch.makeMove({ matchId, move: 'b9c7', actor: 'ui' });
  assert.equal(uiNext.ok, true);
  orch.dispose();
});

await check('关键Loop回归5：绝杀发言保留、暂停不记miss、超时与中止cancel、重启恢复paused', async () => {
  const isoDir = path.join(tmpDir, 'loop-hardening');
  const store = new MatchStore(isoDir);
  // 预置一条重启遗留的 playing 状态机机对局
  const zombieMatch = {
    id: 'zombie-ai-1',
    mode: 'ai-vs-ai',
    status: 'playing',
    seats: {
      red: { kind: 'session', label: '红', sessionId: 'z-r' },
      black: { kind: 'session', label: '黑', sessionId: 'z-b' },
    },
    settings: { turnTimeoutMs: 5000, maxMisses: 2, maxPlies: 100, moveDelayMs: 50 },
    misses: { red: 0, black: 0 },
    cursors: { red: 0, black: 0 },
    chatter: [],
    game: createInitialGame(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  store.saveMatch(zombieMatch, 'seed');

  const orch = new XiangqiOrchestrator({
    store: new MatchStore(isoDir),
    personaBridge: new PersonaBridge({ getSettings: () => services.settings, store }),
    getService: (k) => services[k],
    logger: { warn: () => {}, info: () => {} },
  });
  assert.equal(orch.store.getMatch('zombie-ai-1').status, 'paused', '重启后遗留 playing 机机局应降级为 paused');

  // 构造残局机机局：红车一步绝杀黑将
  const mateGame = createInitialGame();
  const mateParsed = Eng.parseFEN('4k4/R3a4/9/9/9/9/9/9/9/3K5 w - - 0 1');
  mateGame.board = mateParsed.board;
  mateGame.turn = 'r';
  mateGame.fen = Eng.toFEN(mateGame.board, 'r');
  const mateMatch = {
    id: 'mate-ai-1',
    mode: 'ai-vs-ai',
    status: 'playing',
    seats: {
      red: { kind: 'session', label: '红', sessionId: 'mate-r', personaName: '棋圣' },
      black: { kind: 'session', label: '黑', sessionId: 'mate-b', personaName: '老帅' },
    },
    settings: { turnTimeoutMs: 5000, maxMisses: 2, maxPlies: 100, moveDelayMs: 20 },
    misses: { red: 0, black: 0 },
    cursors: { red: 0, black: 0 },
    chatter: [],
    game: mateGame,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  orch.store.saveMatch(mateMatch, 'mate-seed');
  mockSessions.set('mate-r', { sessionId: 'mate-r', cursor: 0, queue: [] });

  nextTurnBehavior = async (sid) => {
    await orch.makeMove({ matchId: 'mate-ai-1', move: 'a1a0', actor: 'agent', callerSessionId: sid });
    return {
      reason: 'idle',
      state: { cursor: 5 },
      output: {
        records: [
          { seq: 4, type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '漂亮绝杀！' }] } } } },
        ],
      },
    };
  };
  orch.launchRunner('mate-ai-1');
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 30));
    if (orch.store.getMatch('mate-ai-1').status === 'over' && orch.store.getMatch('mate-ai-1').chatter.length > 0) break;
  }
  const doneMate = orch.store.getMatch('mate-ai-1');
  assert.equal(doneMate.status, 'over');
  assert.equal(doneMate.game.winner, 'r');
  assert.ok(doneMate.chatter.some((c) => c.text.includes('漂亮绝杀')), '绝杀最后一步的 AI 发言必须完整保留');

  // 验证超时触发 cancel + 回合中暂停不计 miss + stopMatch 触发 cancel
  cancelledLog.length = 0;
  const pauseMatchObj = {
    id: 'pause-timeout-1',
    mode: 'ai-vs-ai',
    status: 'playing',
    seats: {
      red: { kind: 'session', label: '红', sessionId: 'pt-r', personaName: '红' },
      black: { kind: 'session', label: '黑', sessionId: 'pt-b', personaName: '黑' },
    },
    settings: { turnTimeoutMs: 1000, maxMisses: 2, maxPlies: 100, moveDelayMs: 20 },
    misses: { red: 0, black: 0 },
    cursors: { red: 0, black: 0 },
    chatter: [],
    game: createInitialGame(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  orch.store.saveMatch(pauseMatchObj, 'pt-seed');
  mockSessions.set('pt-r', { sessionId: 'pt-r', cursor: 0, queue: [] });

  let phase = 0;
  nextTurnBehavior = async () => {
    phase += 1;
    if (phase === 1) {
      // 第一轮模拟回合中用户点击暂停
      orch.pauseMatch('pause-timeout-1');
      return { reason: 'timeout', state: { cursor: 1 }, output: { records: [] } };
    }
    return new Promise((r) => setTimeout(() => r({ reason: 'idle', state: { cursor: 2 }, output: { records: [] } }), 2000));
  };
  orch.launchRunner('pause-timeout-1');
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 40));
    if (cancelledLog.includes('pt-r')) break;
  }
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(cancelledLog.includes('pt-r'), 'wait 返回 timeout 时应 cancel 残留后台回合');
  assert.equal(orch.store.getMatch('pause-timeout-1').misses.red, 0, '回合中途暂停时超时不应累计 miss');
  cancelledLog.length = 0;
  orch.stopMatch('pause-timeout-1', '测试中止');
  assert.ok(cancelledLog.includes('pt-r') && cancelledLog.includes('pt-b'), 'stopMatch 应主动 cancel 双方会话');
  orch.dispose();
});

await check('思考强度目录透传、selectModel 传递及发言流/前端组件接线', async () => {
  const modelsResp = await httpInvoke('GET', '/api/dsh-xiangqi/models');
  assert.equal(modelsResp.status, 200);
  assert.equal(modelsResp.body.defaultKey, 'opencode-go::DeepSeek-V4.1-Flash');

  const flash = modelsResp.body.options[0];
  assert.equal(flash.defaultEffort, 'medium');
  assert.equal(flash.efforts.length, 3);
  assert.deepEqual(flash.efforts[0], { id: 'low', name: '低', description: '快速响应' });
  assert.deepEqual(flash.efforts[1], { id: 'medium', name: '中' });
  assert.deepEqual(flash.efforts[2], { id: 'high', name: '高', description: '深度推理' });

  const v32 = modelsResp.body.options[1];
  assert.deepEqual(v32.efforts, []);
  assert.equal(v32.reasoning, null);

  // 1) provider + model + reasoningEffort
  selectedModelsLog.length = 0;
  const h1 = await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    createNewSession: true,
    agentColor: 'black',
    personaId: 'old_gentle',
    modelSelection: { provider: 'opencode-go', model: 'DeepSeek-V4.1-Flash', reasoningEffort: 'high' },
    notifyAgent: false,
  });
  assert.equal(h1.status, 200);
  assert.equal(selectedModelsLog[0].reasoningEffort, 'high');
  assert.equal(h1.body.match.seats.black.modelLabel, 'DeepSeek-V4.1-Flash');
  assert.equal(h1.body.match.seats.black.reasoningEffort, 'high');

  // 2) key + reasoningEffort
  selectedModelsLog.length = 0;
  const h2 = await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    createNewSession: true,
    agentColor: 'black',
    personaId: 'old_gentle',
    modelSelection: { key: 'opencode-go::DeepSeek-V4.1-Flash', reasoningEffort: 'low' },
    notifyAgent: false,
  });
  assert.equal(h2.status, 200);
  assert.equal(selectedModelsLog[0].provider, 'opencode-go');
  assert.equal(selectedModelsLog[0].model, 'DeepSeek-V4.1-Flash');
  assert.equal(selectedModelsLog[0].reasoningEffort, 'low');

  // 3) empty reasoningEffort omitted
  selectedModelsLog.length = 0;
  const h3 = await httpInvoke('POST', '/api/dsh-xiangqi/human/new', {
    createNewSession: true,
    agentColor: 'black',
    personaId: 'old_gentle',
    modelSelection: { provider: 'opencode-go', model: 'DeepSeek-V3.2', reasoningEffort: '' },
    notifyAgent: false,
  });
  assert.equal(h3.status, 200);
  assert.equal(selectedModelsLog[0].model, 'DeepSeek-V3.2');
  assert.equal(selectedModelsLog[0].reasoningEffort, undefined);

  // 4) AI-vs-AI distinct reasoningEffort persisted on seats and chatter
  selectedModelsLog.length = 0;
  let aiStep = 0;
  nextTurnBehavior = async (sid) => {
    aiStep += 1;
    const s = mockSessions.get(sid);
    if (aiStep === 1) {
      await callTool('xiangqi_move', { move: '炮二平五' }, sid);
      s.cursor = 30;
      return {
        reason: 'idle',
        state: { cursor: 30 },
        output: {
          records: [
            { seq: 29, type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '高强度思考开局！' }] } } } },
          ],
        },
      };
    }
    return new Promise((r) => setTimeout(() => r({ reason: 'idle', state: { cursor: s?.cursor || 0 }, output: { records: [] } }), 4000));
  };

  const started = await httpInvoke('POST', '/api/dsh-xiangqi/ai-match/start', {
    red: { createNew: true, personaId: 'street_king', modelSelection: { provider: 'opencode-go', model: 'DeepSeek-V4.1-Flash', reasoningEffort: 'high' } },
    black: { createNew: true, personaId: 'old_gentle', modelSelection: { provider: 'opencode-go', model: 'DeepSeek-V4.1-Flash', reasoningEffort: 'low' } },
    turnTimeoutMs: 15000,
    maxMisses: 2,
    moveDelayMs: 100,
  });
  assert.equal(started.status, 200);
  const matchId = started.body.match.id;
  assert.equal(started.body.match.seats.red.reasoningEffort, 'high');
  assert.equal(started.body.match.seats.black.reasoningEffort, 'low');
  assert.equal(selectedModelsLog[0].reasoningEffort, 'high');
  assert.equal(selectedModelsLog[1].reasoningEffort, 'low');

  let chatterFound = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 80));
    const d = await httpInvoke('GET', `/api/dsh-xiangqi/match?matchId=${encodeURIComponent(matchId)}`);
    if (d.body.match.chatter.length >= 1) {
      chatterFound = d.body.match.chatter[0];
      break;
    }
  }
  assert.ok(chatterFound, '应采集到红方发言');
  assert.equal(chatterFound.reasoningEffort, 'high');
  await httpInvoke('POST', '/api/dsh-xiangqi/match/delete', { matchId });

  // 5) client.js wiring
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const clientSrc = fs.readFileSync(path.join(pkgRoot, 'client', 'client.js'), 'utf8');
  assert.ok(clientSrc.includes('function ModelEffortPicker'), 'client.js 应包含 ModelEffortPicker 组件');
  assert.ok(clientSrc.includes('reasoningEffort'), 'client.js 应传递并展示 reasoningEffort');
  assert.ok(clientSrc.includes('buildModelSelectionPayload'), 'client.js 应使用 buildModelSelectionPayload');
});

await check('DSH 0.4.0+ 兼容：modelController.catalog、llm 回退与 environments.mainDirectory', async () => {
  const store04 = new MatchStore(path.join(tmpDir, 'dsh04-compat'));
  const persona04 = new PersonaBridge({ getSettings: () => null, store: store04 });

  // 1) DSH 0.4.0+: sessionController 无 modelCatalog，改由 modelController.catalog 提供
  const svcs04 = {
    modelController: {
      async catalog() {
        return {
          default: { provider: 'opencode-go', model: 'gemini-4-argon', reasoningEffort: 'medium' },
          groups: [
            {
              id: 'opencode-go',
              name: 'opencode-go',
              models: [
                {
                  id: 'gemini-4-argon',
                  name: 'Gemini 4 Argon',
                  reasoning: {
                    efforts: [
                      { id: 'low', name: 'Low' },
                      { id: 'medium', name: 'Medium' },
                      { id: 'high', name: 'High' },
                    ],
                  },
                },
              ],
            },
          ],
        };
      },
    },
    sessionController: {},
    workspaceRegistry: {
      list() {
        return [
          { id: 'ws-1', title: '其他项目', defaultEnvironmentId: 'env-1' },
          { id: 'ws-2', title: '我的棋局', defaultEnvironmentId: 'env-2' },
        ];
      },
      environments: {
        mainDirectory(envId) {
          return envId === 'env-2' ? 'D:/工作表/网页小游戏/AI对话象棋' : 'D:/other';
        },
      },
    },
  };
  const orch04 = new XiangqiOrchestrator({
    store: store04,
    personaBridge: persona04,
    getService: (k) => svcs04[k] || null,
    logger: { warn: () => {}, info: () => {} },
  });
  const m04 = await orch04.listModels();
  assert.equal(m04.available, true);
  assert.equal(m04.defaultKey, 'opencode-go::gemini-4-argon');
  assert.equal(m04.options.length, 1);
  assert.equal(m04.options[0].efforts.length, 3);

  const ws04 = orch04.listWorkspaces();
  assert.equal(ws04.available, true);
  assert.equal(ws04.workspaces[1].path, 'D:/工作表/网页小游戏/AI对话象棋');
  assert.equal(ws04.defaultWorkspaceId, 'ws-2');
  orch04.dispose();

  // 2) 直接 llm 注册表回退（无 modelController 也无 sessionController.modelCatalog）
  const svcsLlm = {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }),
    },
    llm: {
      listProviders: () => [
        { id: 'deepseek-official', name: 'DeepSeek' },
        { id: 'broken-provider', name: 'Broken' },
      ],
      async listModels(pid) {
        if (pid === 'broken-provider') throw new Error('boom');
        return [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }];
      },
      async resolveModelInfo() {
        return {
          reasoning: {
            defaultEffort: 'high',
            efforts: [
              { id: 'off', name: 'Off' },
              { id: 'high', name: 'High' },
            ],
          },
        };
      },
    },
  };
  const orchLlm = new XiangqiOrchestrator({
    store: store04,
    personaBridge: persona04,
    getService: (k) => svcsLlm[k] || null,
    logger: { warn: () => {}, info: () => {} },
  });
  const mLlm = await orchLlm.listModels();
  assert.equal(mLlm.available, true);
  assert.equal(mLlm.defaultKey, 'deepseek-official::deepseek-flash');
  assert.equal(mLlm.options.length, 1);
  assert.equal(mLlm.options[0].defaultEffort, 'high');
  assert.equal(mLlm.options[0].efforts.length, 2);
  orchLlm.dispose();
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
