/**
 * 统一对局服务与机机裁判编排器：
 *  - 人机对局创建（复用当前会话或新建 `xiangqi` preset 会话 + 绑定 dsh-soul-md 人设）
 *  - 人类通过 UI/命令落子后的共享处理（写入状态 + SSE 广播 + 自动唤醒 AI 应对）
 *  - 机机对战裁判循环（双会话交替 prompt -> wait -> 校验落子 -> 超时/违规判负 -> 暂停/恢复/停止）
 */

import {
  RED,
  BLACK,
  SIDE_CN,
  createInitialGame,
  renderCompactBoard,
  positionStatus,
  listLegalMoves,
  applyMoveToGame,
  undoMovesInGame,
  exportPGN,
  buildBoardPayload,
} from './rules.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toColorCode = (v) => (v === 'red' || v === 'r' ? RED : BLACK);
const oppositeColor = (c) => (c === RED ? BLACK : RED);

function extractAssistantTexts(records = []) {
  const ordered = [];
  for (const rec of records) {
    const ev = rec && rec.type === 'event' ? rec.event : null;
    if (!ev || ev.type !== 'assistant/message') continue;
    const content = ev.data?.message?.content;
    if (!Array.isArray(content)) continue;
    const joined = content
      .filter((part) => part && part.type === 'text')
      .map((part) => part.text || '')
      .join('')
      .trim();
    if (!joined) continue;
    ordered.push({
      seq: typeof rec.seq === 'number' ? rec.seq : (typeof ev.seq === 'number' ? ev.seq : null),
      text: joined,
    });
  }
  // SessionWaitOutput.records 默认 newest first，这里统一整理为时间正序并去重
  if (ordered.every((x) => x.seq !== null)) {
    ordered.sort((a, b) => a.seq - b.seq);
  } else {
    ordered.reverse();
  }
  const seen = new Set();
  const texts = [];
  for (const item of ordered) {
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    texts.push(item.text);
  }
  return texts;
}

function normalizeModelSpec(spec) {
  if (!spec) return null;
  if (typeof spec === 'string') {
    const [provider, ...rest] = spec.split('::');
    const model = rest.join('::');
    return provider && model ? { provider, model } : null;
  }
  const effort = typeof spec.reasoningEffort === 'string' ? spec.reasoningEffort.trim() : '';
  if (spec.provider && spec.model) {
    return {
      provider: String(spec.provider),
      model: String(spec.model),
      ...(effort ? { reasoningEffort: effort } : {}),
    };
  }
  if (typeof spec.key === 'string') {
    const [provider, ...rest] = spec.key.split('::');
    const model = rest.join('::');
    if (provider && model) {
      return {
        provider,
        model,
        ...(effort ? { reasoningEffort: effort } : {}),
      };
    }
  }
  return null;
}

function summarizeTitle(match) {
  if (!match) return '';
  if (match.title) return match.title;
  const r = match.seats?.red?.personaName || match.seats?.red?.label || '红方';
  const b = match.seats?.black?.personaName || match.seats?.black?.label || '黑方';
  return `${r} vs ${b}`;
}

export class XiangqiOrchestrator {
  constructor({ store, personaBridge, getService, logger }) {
    this.store = store;
    this.personaBridge = personaBridge;
    this.getService = getService;
    this.logger = logger;
    /** @type {Map<string, { abort: AbortController, paused: boolean }>} */
    this.runners = new Map();
    this.disposed = false;
    this._recoverStaleMatches();
  }

  _recoverStaleMatches() {
    for (const match of this.store.listMatches()) {
      if (match.mode === 'ai-vs-ai' && match.status === 'playing' && !match.game?.over) {
        match.status = 'paused';
        this.store.saveMatch(match, 'recovered-paused');
      }
    }
  }

  cancelSessionTurn(sessionId) {
    if (!sessionId) return;
    const sc = this.getService('sessionController');
    if (!sc || typeof sc.cancel !== 'function') return;
    try {
      const maybePromise = sc.cancel({ sessionId });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      /* ignore */
    }
  }

  _cancelMatchSessions(matchId) {
    const match = this.store.getMatch(matchId);
    if (!match || match.mode !== 'ai-vs-ai') return;
    this.cancelSessionTurn(match.seats?.red?.sessionId);
    this.cancelSessionTurn(match.seats?.black?.sessionId);
  }

  dispose() {
    this.disposed = true;
    for (const [matchId, runner] of this.runners) {
      this._cancelMatchSessions(matchId);
      try {
        runner.abort.abort();
      } catch {
        /* ignore */
      }
    }
    this.runners.clear();
  }

  /** 带 agent-busy 退避重试的安全投递。 */
  async safePrompt(sessionId, text, signal) {
    const sc = this.getService('sessionController');
    if (!sc) throw new Error('sessionController 服务不可用，无法向会话投递消息。');

    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal?.aborted || this.disposed) return null;
      try {
        return await sc.prompt(
          {
            requestId: `xq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text }],
          },
          signal || new AbortController().signal,
        );
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err?.code || '');
        if (/busy|writer-held|locked/i.test(msg) && attempt < 3) {
          await sleep(600 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error('投递消息失败');
  }

  /** 枚举可用模型目录（兼容 DSH 0.4+ modelController.catalog、0.2.x sessionController.modelCatalog 及直接 llm 注册表）。 */
  async listModels() {
    let cat = null;
    try {
      const mc = this.getService('modelController');
      if (mc && typeof mc.catalog === 'function') {
        cat = await mc.catalog();
      } else {
        const sc = this.getService('sessionController');
        if (sc && typeof sc.modelCatalog === 'function') {
          cat = await sc.modelCatalog();
        } else {
          const llm = this.getService('llm');
          if (llm && typeof llm.listProviders === 'function' && typeof llm.listModels === 'function') {
            const providers = (await llm.listProviders()) || [];
            const groups = [];
            for (const p of providers) {
              if (!p?.id) continue;
              try {
                const listed = (await llm.listModels(p.id)) || [];
                const models = [];
                for (const m of listed) {
                  let reasoning;
                  if (typeof llm.resolveModelInfo === 'function') {
                    try {
                      const info = await llm.resolveModelInfo(p.id, m.id);
                      if (info?.reasoning) reasoning = info.reasoning;
                    } catch {
                      /* 单个模型详情失败不影响列表 */
                    }
                  }
                  models.push({
                    id: m.id,
                    name: m.name || m.id,
                    ...(m.description === undefined ? {} : { description: m.description }),
                    ...(reasoning === undefined ? {} : { reasoning }),
                    ...(m.badge === undefined ? {} : { badge: m.badge }),
                  });
                }
                if (models.length > 0) {
                  groups.push({ id: p.id, name: p.name || p.id, models });
                }
              } catch {
                /* 单个服务商失败不影响其他服务商 */
              }
            }
            const defaultSvc = this.getService('agentDefaultModel');
            const defaultSel = typeof defaultSvc?.currentSelection === 'function'
              ? defaultSvc.currentSelection() || null
              : null;
            cat = { default: defaultSel, groups };
          }
        }
      }
      if (!cat) {
        return { available: false, default: null, defaultKey: '', groups: [], options: [] };
      }
      const options = [];
      for (const grp of cat?.groups || []) {
        for (const m of grp?.models || []) {
          const efforts = Array.isArray(m.reasoning?.efforts)
            ? m.reasoning.efforts
                .filter((ef) => ef && ef.id)
                .map((ef) => ({
                  id: String(ef.id),
                  name: String(ef.name || ef.id),
                  ...(ef.description ? { description: String(ef.description) } : {}),
                }))
            : [];
          const defaultEffort = m.reasoning?.defaultEffort ? String(m.reasoning.defaultEffort) : '';
          const reasoning = m.reasoning
            ? {
                efforts,
                ...(defaultEffort ? { defaultEffort } : {}),
              }
            : null;
          options.push({
            key: `${grp.id}::${m.id}`,
            provider: grp.id,
            providerName: grp.name || grp.id,
            model: m.id,
            name: m.name || m.id,
            label: `${m.name || m.id} (${grp.name || grp.id})`,
            defaultEffort,
            efforts,
            reasoning,
          });
        }
      }
      const defaultKey =
        cat?.default?.provider && cat?.default?.model
          ? `${cat.default.provider}::${cat.default.model}`
          : '';
      return {
        available: true,
        default: cat?.default || null,
        defaultKey,
        groups: cat?.groups || [],
        options,
      };
    } catch (err) {
      return { available: false, default: null, defaultKey: '', groups: [], options: [], error: err.message };
    }
  }

  /** 枚举已有工作区（兼容 DSH 0.4+ environments.mainDirectory 与旧版 Workspace.path）。 */
  listWorkspaces() {
    const reg = this.getService('workspaceRegistry');
    const prefWs = this.store.getPreferences().defaultWorkspaceId;
    if (!reg || typeof reg.list !== 'function') {
      return { available: false, workspaces: [], defaultWorkspaceId: prefWs || '' };
    }
    try {
      const list = (reg.list() || []).map((w) => {
        let wsPath = w.path || '';
        if (!wsPath && w.defaultEnvironmentId && typeof reg.environments?.mainDirectory === 'function') {
          try {
            wsPath = reg.environments.mainDirectory(w.defaultEnvironmentId) || '';
          } catch {
            wsPath = '';
          }
        }
        return {
          id: w.id,
          title: w.title || wsPath || w.id,
          path: wsPath,
        };
      });
      let defaultWorkspaceId = '';
      if (prefWs === '__ungrouped__') {
        defaultWorkspaceId = '__ungrouped__';
      } else if (prefWs && list.some((w) => w.id === prefWs)) {
        defaultWorkspaceId = prefWs;
      } else {
        const chessWs = list.find((w) => /象棋|xiangqi/i.test(`${w.title || ''} ${w.path || ''}`));
        defaultWorkspaceId = chessWs?.id || list[0]?.id || '';
      }
      return { available: true, workspaces: list, defaultWorkspaceId };
    } catch (err) {
      return { available: false, workspaces: [], defaultWorkspaceId: prefWs || '', error: err.message };
    }
  }

  /** 为指定会话设置模型（若失败仅记录告警，不阻塞开局）。 */
  async applyModelSelection(sessionId, modelSpec) {
    const spec = normalizeModelSpec(modelSpec);
    if (!spec || !sessionId) return null;
    const sc = this.getService('sessionController');
    if (!sc || typeof sc.selectModel !== 'function') return null;
    try {
      const res = await sc.selectModel({
        sessionId,
        provider: spec.provider,
        model: spec.model,
        ...(spec.reasoningEffort ? { reasoningEffort: spec.reasoningEffort } : {}),
      });
      return res?.selected || spec;
    } catch (err) {
      this.logger?.warn?.(`[dsh-xiangqi] 设置会话模型失败 (${sessionId}): ${err.message}`);
      return spec;
    }
  }

  /** 新建专用 `xiangqi` preset 会话并挂好标题、工作区和模型（若有）。 */
  async createDedicatedSession({ title, personaId, workspaceId, cwd, modelSelection }) {
    const sc = this.getService('sessionController');
    if (!sc) throw new Error('sessionController 不可用，无法新建专用象棋会话。');

    const effectiveWs =
      workspaceId && workspaceId !== '__ungrouped__'
        ? workspaceId
        : !workspaceId
          ? this.listWorkspaces().defaultWorkspaceId
          : '';

    const createReq = { agentPreset: 'xiangqi' };
    if (effectiveWs && effectiveWs !== '__ungrouped__') {
      createReq.workspaceId = effectiveWs;
    } else if (cwd) {
      createReq.cwd = cwd;
    }
    if (workspaceId) {
      this.store.setPreferences({ defaultWorkspaceId: workspaceId });
    }

    const created = await sc.create(createReq);
    const sessionId = created.sessionId;
    if (title && typeof sc.rename === 'function') {
      try {
        await sc.rename({ sessionId, title });
      } catch {
        /* 命名失败不影响对局 */
      }
    }
    let persona = null;
    if (personaId) {
      const bound = await this.personaBridge.bindSessionPersona(sessionId, personaId);
      persona = bound.persona || null;
    }
    const selectedModel = await this.applyModelSelection(sessionId, modelSelection);
    return { sessionId, persona, selectedModel, workspaceId: effectiveWs || '' };
  }

  /** 枚举已有会话（供机机对战选择）。 */
  async listSessions() {
    const sc = this.getService('sessionController');
    if (!sc || typeof sc.list !== 'function') {
      return { available: false, sessions: [] };
    }
    try {
      const res = await sc.list({}, new AbortController().signal);
      const list = res?.items || res?.sessions || [];
      const rows = list
        .filter((s) => s.origin !== 'subagent')
        .map((s) => ({
          sessionId: s.sessionId,
          title: s.projections?.values?.title || s.cwd?.split(/[\\/]/).filter(Boolean).pop() || s.sessionId,
          running: !!s.running,
          blank: !!s.blank,
          updatedAt: s.updatedAt,
          preset: s.projections?.values?.agentPreset || null,
          boundMatchId: this.store.getBinding(s.sessionId)?.matchId || null,
          persona: this.store.getSessionPersona(s.sessionId),
        }));
      return { available: true, sessions: rows };
    } catch (err) {
      return { available: false, sessions: [], error: err.message };
    }
  }

  /** 创建人机对局（可在当前会话，或新建专用 xiangqi 会话）。 */
  async createHumanMatch({
    sessionId,
    createNewSession = false,
    agentColor = 'black',
    personaId = '',
    workspaceId = '',
    modelSelection = null,
    maxUndo = 3,
    notifyAgent = true,
  } = {}) {
    let targetSessionId = sessionId;
    let boundPersona = null;
    let selectedModel = null;

    if (createNewSession || !targetSessionId) {
      const pInfo = personaId ? this.personaBridge.resolvePersona(personaId) : this.personaBridge.builtins[0];
      const title = `象棋对弈 · ${pInfo?.name || 'AI 棋手'}`;
      const created = await this.createDedicatedSession({
        title,
        personaId: pInfo?.id || personaId,
        workspaceId,
        modelSelection,
      });
      targetSessionId = created.sessionId;
      boundPersona = created.persona;
      selectedModel = created.selectedModel;
    } else {
      if (personaId) {
        const res = await this.personaBridge.bindSessionPersona(targetSessionId, personaId);
        boundPersona = res.persona || null;
      } else {
        const existing = this.store.getSessionPersona(targetSessionId);
        if (existing) boundPersona = this.personaBridge.resolvePersona(existing);
      }
      selectedModel = await this.applyModelSelection(targetSessionId, modelSelection);
    }

    const agentSeatCode = toColorCode(agentColor);
    const humanSeatCode = oppositeColor(agentSeatCode);
    const agentKey = agentSeatCode === RED ? 'red' : 'black';
    const humanKey = humanSeatCode === RED ? 'red' : 'black';

    const match = {
      id: this.store.nextId('human'),
      mode: 'human',
      title: `人机 · ${boundPersona?.cardName || 'AI 棋手'}`,
      status: 'playing',
      game: createInitialGame(),
      seats: {
        [humanKey]: { kind: 'human', label: '玩家' },
        [agentKey]: {
          kind: 'session',
          sessionId: targetSessionId,
          personaId: boundPersona?.id || '',
          personaName: boundPersona?.cardName || 'AI 棋手',
          modelLabel: selectedModel ? selectedModel.model : '',
          reasoningEffort: selectedModel?.reasoningEffort || '',
          label: boundPersona?.name || 'AI 棋手',
        },
      },
      settings: {
        maxUndo: Math.max(0, Number(maxUndo ?? 3)),
        undoUsed: 0,
      },
      misses: { red: 0, black: 0 },
      cursors: { red: 0, black: 0 },
      chatter: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.store.saveMatch(match, 'created');
    this.store.bindSession(targetSessionId, {
      matchId: match.id,
      seat: agentKey,
      agentSeat: agentKey,
    });

    // 若 AI 执红先手且来自 UI/命令触发，自动投递开局指令唤醒模型走第一步
    if (notifyAgent && match.game.turn === agentSeatCode) {
      const sc = this.getService('sessionController');
      if (sc) {
        const promptText = [
          `【棋局裁判】新局已开启，你执${SIDE_CN[agentSeatCode]}先行（对手玩家执${SIDE_CN[humanSeatCode]}）。`,
          '本局完全靠你自己棋理思考（无本地引擎评分）。请先用一句话以你的人设跟玩家打个招呼，并调用 xiangqi_move 走出你的第一步（如需查看合法着法可调用 xiangqi_legal_moves）。',
        ].join('\n');
        void this.safePrompt(targetSessionId, promptText).catch((err) => {
          this.logger?.warn?.(`[dsh-xiangqi] 唤醒 AI 先手失败: ${err.message}`);
        });
      }
    }

    return { ok: true, match, sessionId: targetSessionId };
  }

  /**
   * 共享落子入口（同时服务 工具 / 斜杠命令 / UI 点击）。
   * @param {object} opts
   * @param {string} opts.matchId
   * @param {string} opts.move
   * @param {'human'|'agent'|'ui'|'command'} [opts.actor]
   * @param {string} [opts.callerSessionId] - 工具调用方所属会话，机机对战时校验回合归属
   */
  async makeMove({ matchId, move, actor = 'agent', callerSessionId = null }) {
    const match = this.store.getMatch(matchId);
    if (!match) return { ok: false, error: '未找到对应棋局，请先开局。' };
    if (match.status === 'paused') {
      return { ok: false, error: '对局当前处于暂停状态，恢复后再继续走子。' };
    }
    if (match.status === 'over' || match.game.over) {
      return { ok: false, error: `本局已结束（${match.game.result || '已分胜负'}）。` };
    }

    const turnSeatKey = match.game.turn === RED ? 'red' : 'black';
    const turnSeat = match.seats[turnSeatKey];

    // 机机对战时强制校验回合归属，防止一方越权走子，且禁止 UI/命令替 AI 走子
    if (match.mode === 'ai-vs-ai') {
      if (actor === 'ui' || actor === 'command') {
        return { ok: false, error: '当前为 AI 自动博弈对局，不能手动替 AI 走棋。' };
      }
      if (callerSessionId && turnSeat?.sessionId !== callerSessionId) {
        return {
          ok: false,
          error: `现在轮到${SIDE_CN[match.game.turn]}走棋，不是你的回合，请等待裁判通知。`,
        };
      }
    }

    // 人机对战：UI/命令仅在轮到玩家时允许走子；Agent 在自己刚落子后 3s 内不得连续替玩家走子
    if (match.mode === 'human') {
      const agentSeat = match.seats?.red?.kind === 'session' ? 'red' : 'black';
      if ((actor === 'ui' || actor === 'command') && turnSeat?.kind !== 'human') {
        return {
          ok: false,
          error: '当前轮到 AI 思考走棋，请等待 AI 落子。',
        };
      }
      if (
        actor === 'agent' &&
        turnSeatKey !== agentSeat &&
        match.lastAgentOwnMoveAt &&
        Date.now() - match.lastAgentOwnMoveAt < 3000
      ) {
        return {
          ok: false,
          error: '你本回合已落子，请等待玩家走棋，不要替玩家走子。',
        };
      }
    }

    const res = applyMoveToGame(match.game, move);
    if (!res.ok) return res;

    if (match.mode === 'human') {
      const agentSeat = match.seats?.red?.kind === 'session' ? 'red' : 'black';
      if (actor === 'agent' && turnSeatKey === agentSeat) {
        match.lastAgentOwnMoveAt = Date.now();
      } else {
        match.lastAgentOwnMoveAt = 0;
      }
    }

    if (match.game.over) {
      match.status = 'over';
      if (!(match.mode === 'ai-vs-ai' && actor === 'agent')) {
        this.stopRunner(match.id);
      }
    }

    this.store.saveMatch(match, 'move');

    // UI 或斜杠命令完成人类落子后，若仍未结束且轮到 AI，唤醒同一会话中的 AI 应对
    let agentNotified = false;
    if ((actor === 'ui' || actor === 'command') && match.mode === 'human' && !match.game.over) {
      const nextSeatKey = match.game.turn === RED ? 'red' : 'black';
      const nextSeat = match.seats[nextSeatKey];
      if (nextSeat?.kind === 'session' && nextSeat.sessionId) {
        const sc = this.getService('sessionController');
        if (sc) {
          const rec = res.record;
          const pos = res.info;
          const wakeText = [
            `【棋局裁判】玩家刚走了「${rec.notation}」（${rec.coord}${rec.captured ? `，吃${rec.captured}` : ''}）${pos.check ? '，正在将军！' : '。'}`,
            `现在轮到你（${SIDE_CN[match.game.turn]}）走棋。请结合你的棋理思考，直接调用 xiangqi_move 落子（如需查询可走着法可调用 xiangqi_legal_moves），并按你的人设与玩家对话。`,
          ].join('\n');
          agentNotified = true;
          void this.safePrompt(nextSeat.sessionId, wakeText).catch((err) => {
            this.logger?.warn?.(`[dsh-xiangqi] 通知 AI 应对失败: ${err.message}`);
          });
        }
      }
    }

    return {
      ok: true,
      match,
      record: res.record,
      info: res.info,
      agentNotified,
    };
  }

  /** 共享悔棋入口。 */
  undo({ matchId, steps = 1 }) {
    const match = this.store.getMatch(matchId);
    if (!match) return { ok: false, error: '未找到棋局。' };
    if (match.mode === 'ai-vs-ai') {
      return { ok: false, error: '机机对战模式不支持悔棋。' };
    }
    const maxUndo = Number(match.settings?.maxUndo ?? 3);
    const used = Number(match.settings?.undoUsed ?? 0);
    if (used >= maxUndo) {
      return { ok: false, error: `本局悔棋次数已用完（上限 ${maxUndo} 次）。` };
    }
    const res = undoMovesInGame(match.game, steps);
    if (!res.ok) return res;
    match.settings.undoUsed = used + 1;
    match.lastAgentOwnMoveAt = 0;
    match.status = 'playing';
    this.store.saveMatch(match, 'undo');
    return {
      ok: true,
      match,
      undone: res.undone,
      remainingUndo: Math.max(0, maxUndo - match.settings.undoUsed),
    };
  }

  /** 共享认输/判负入口。 */
  resign({ matchId, winnerColor = null, loserColor = null, reason = '认输' }) {
    const match = this.store.getMatch(matchId);
    if (!match) return { ok: false, error: '未找到棋局。' };
    if (match.game.over) return { ok: true, match, alreadyOver: true };

    let winCode = winnerColor ? toColorCode(winnerColor) : null;
    if (!winCode && loserColor) winCode = oppositeColor(toColorCode(loserColor));
    if (!winCode) winCode = oppositeColor(match.game.turn);

    match.game.over = true;
    match.game.winner = winCode;
    match.game.reason = reason || '认输';
    match.game.result = `${SIDE_CN[winCode]}胜（${match.game.reason}）。`;
    match.status = 'over';
    this.stopRunner(match.id);
    this.store.saveMatch(match, 'resign');
    return { ok: true, match };
  }

  /** 发起机机双会话对战。 */
  async startAiMatch({
    red = {},
    black = {},
    workspaceId = '',
    turnTimeoutMs = 90000,
    maxMisses = 2,
    maxPlies = 160,
    moveDelayMs = 1200,
    title = '',
  } = {}) {
    const sc = this.getService('sessionController');
    if (!sc) {
      throw new Error('sessionController 服务不可用，无法发起双会话机机对战。');
    }

    const prepareSeat = async (spec, seatName) => {
      if (spec.sessionId && !spec.createNew) {
        if (spec.personaId) {
          await this.personaBridge.bindSessionPersona(spec.sessionId, spec.personaId);
        }
        const selectedModel = await this.applyModelSelection(spec.sessionId, spec.modelSelection);
        const pName = spec.personaId
          ? this.personaBridge.resolvePersona(spec.personaId)?.cardName
          : this.store.getSessionPersona(spec.sessionId) || '已有会话';
        return {
          kind: 'session',
          sessionId: spec.sessionId,
          personaId: spec.personaId || '',
          personaName: pName,
          modelLabel: selectedModel ? selectedModel.model : '',
          reasoningEffort: selectedModel?.reasoningEffort || '',
          label: `${seatName} · ${pName}`,
        };
      }
      const pInfo = spec.personaId
        ? this.personaBridge.resolvePersona(spec.personaId)
        : this.personaBridge.builtins[seatName === '红方' ? 0 : 1];
      const created = await this.createDedicatedSession({
        title: spec.title || `机机对战(${seatName}) · ${pInfo?.name || 'AI'}`,
        personaId: pInfo?.id || spec.personaId,
        workspaceId: spec.workspaceId || workspaceId,
        modelSelection: spec.modelSelection,
      });
      return {
        kind: 'session',
        sessionId: created.sessionId,
        personaId: created.persona?.id || '',
        personaName: created.persona?.cardName || pInfo?.cardName || 'AI',
        modelLabel: created.selectedModel ? created.selectedModel.model : '',
        reasoningEffort: created.selectedModel?.reasoningEffort || '',
        label: `${seatName} · ${created.persona?.name || pInfo?.name || 'AI'}`,
      };
    };

    const redSeat = await prepareSeat(red, '红方');
    const blackSeat = await prepareSeat(black, '黑方');
    if (redSeat.sessionId === blackSeat.sessionId) {
      throw new Error('红方与黑方不能选择同一个会话，请使用两个独立会话。');
    }

    const match = {
      id: this.store.nextId('ai'),
      mode: 'ai-vs-ai',
      title: title || `${redSeat.personaName} (红) vs ${blackSeat.personaName} (黑)`,
      status: 'playing',
      game: createInitialGame(),
      seats: { red: redSeat, black: blackSeat },
      settings: {
        turnTimeoutMs: Math.max(15000, Math.min(300000, Number(turnTimeoutMs) || 90000)),
        maxMisses: Math.max(1, Math.min(5, Number(maxMisses) || 2)),
        maxPlies: Math.max(20, Math.min(400, Number(maxPlies) || 160)),
        moveDelayMs: Math.max(200, Math.min(10000, Number(moveDelayMs) || 1200)),
      },
      misses: { red: 0, black: 0 },
      cursors: { red: 0, black: 0 },
      chatter: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.store.saveMatch(match, 'ai-match-created');
    this.store.bindSession(redSeat.sessionId, { matchId: match.id, seat: 'red', agentSeat: 'red' });
    this.store.bindSession(blackSeat.sessionId, { matchId: match.id, seat: 'black', agentSeat: 'black' });

    this.launchRunner(match.id);
    return { ok: true, match };
  }

  launchRunner(matchId) {
    this.stopRunner(matchId);
    const runner = { abort: new AbortController(), paused: false };
    this.runners.set(matchId, runner);
    void this._runAiLoop(matchId, runner).finally(() => {
      if (this.runners.get(matchId) === runner) {
        this.runners.delete(matchId);
      }
    });
  }

  stopRunner(matchId) {
    const runner = this.runners.get(matchId);
    if (runner) {
      try {
        runner.abort.abort();
      } catch {
        /* ignore */
      }
      this.runners.delete(matchId);
    }
  }

  pauseMatch(matchId) {
    const match = this.store.getMatch(matchId);
    if (!match) return { ok: false, error: '未找到对局' };
    if (match.game.over || match.status === 'over') return { ok: false, error: '对局已结束' };
    match.status = 'paused';
    const runner = this.runners.get(matchId);
    if (runner) runner.paused = true;
    this.store.saveMatch(match, 'paused');
    return { ok: true, match };
  }

  resumeMatch(matchId) {
    const match = this.store.getMatch(matchId);
    if (!match) return { ok: false, error: '未找到对局' };
    if (match.game.over || match.status === 'over') return { ok: false, error: '对局已结束' };
    match.status = 'playing';
    this.store.saveMatch(match, 'resumed');
    const runner = this.runners.get(matchId);
    if (runner) runner.paused = false;
    else if (match.mode === 'ai-vs-ai') this.launchRunner(matchId);
    return { ok: true, match };
  }

  stopMatch(matchId, reason = '裁判中止对局') {
    const match = this.store.getMatch(matchId);
    if (!match) return { ok: false, error: '未找到对局' };
    this._cancelMatchSessions(matchId);
    this.stopRunner(matchId);
    if (!match.game.over) {
      match.game.over = true;
      match.game.winner = 'draw';
      match.game.reason = reason;
      match.game.result = `对局中止（${reason}）。`;
    }
    match.status = 'over';
    this.store.saveMatch(match, 'stopped');
    return { ok: true, match };
  }

  deleteMatch(matchId) {
    this._cancelMatchSessions(matchId);
    this.stopRunner(matchId);
    const removed = this.store.deleteMatch(matchId);
    if (!removed) return { ok: false, error: '未找到要删除的对局' };
    return { ok: true, deletedId: matchId };
  }

  async _runAiLoop(matchId, runner) {
    const sc = this.getService('sessionController');
    if (!sc) return;

    while (!this.disposed && !runner.abort.signal.aborted) {
      const match = this.store.getMatch(matchId);
      if (!match || match.game.over || match.status === 'over') break;

      if (match.status === 'paused' || runner.paused) {
        await sleep(500);
        continue;
      }

      if (match.game.history.length >= match.settings.maxPlies) {
        match.game.over = true;
        match.game.winner = 'draw';
        match.game.reason = `超过最大步数上限（${match.settings.maxPlies} 步）`;
        match.game.result = `双方大战 ${match.settings.maxPlies} 步未分胜负，裁定和棋。`;
        match.status = 'over';
        this.store.saveMatch(match, 'max-plies-draw');
        break;
      }

      const seatKey = match.game.turn === RED ? 'red' : 'black';
      const seat = match.seats[seatKey];
      const sessionId = seat?.sessionId;
      if (!sessionId) {
        this.resign({ matchId, loserColor: seatKey, reason: '缺少有效会话' });
        break;
      }

      const beforePly = match.game.history.length;
      const lastMove = beforePly > 0 ? match.game.history[beforePly - 1] : null;
      const lastChat = match.chatter.length ? match.chatter[match.chatter.length - 1] : null;
      const pos = positionStatus(match.game.board, match.game.turn);

      const promptLines = [
        `【棋局裁判】第 ${beforePly + 1} 手，现在轮到你（${SIDE_CN[match.game.turn]}）走棋。`,
      ];
      if (lastMove) {
        promptLines.push(
          `对手刚才走了：${lastMove.notation}（${lastMove.coord}${lastMove.captured ? `，吃${lastMove.captured}` : ''}）${pos.check ? '【你正在被将军！】' : ''}`,
        );
      } else {
        promptLines.push('你是红方先手，请开局走第一步。');
      }
      if (lastChat && lastChat.color !== match.game.turn && lastChat.text) {
        promptLines.push(`对手对你说：「${lastChat.text.slice(0, 220)}」`);
      }
      if (match.misses[seatKey] > 0) {
        promptLines.push(
          `⚠️ 提醒：上一轮你未能成功落子（连续 ${match.settings.maxMisses} 次未落子将被判负）。请务必调用 xiangqi_move 完成走子！`,
        );
      }
      promptLines.push('', '当前棋盘：', renderCompactBoard(match.game.board), '');
      promptLines.push(
        '请完全依靠你自己的棋理思考落子（如需确认某个棋子或全局可走着法，可先调用 xiangqi_legal_moves）。决定好后请调用 xiangqi_move 落子，并用符合你人设的简短口吻说一两句话。',
      );

      try {
        if (!match.cursors) match.cursors = { red: 0, black: 0 };
        let beforeCursor = Number(match.cursors[seatKey] || 0);
        if (typeof sc.state === 'function') {
          try {
            const st = await sc.state({ sessionId }, runner.abort.signal);
            if (typeof st?.cursor === 'number') beforeCursor = st.cursor;
          } catch {
            /* 冷会话可能尚未初始化 state，回退已有 cursor */
          }
        }

        await this.safePrompt(sessionId, promptLines.join('\n'), runner.abort.signal);
        const waitRes = await sc.wait(
          { sessionId, afterSeq: beforeCursor, timeoutMs: match.settings.turnTimeoutMs },
          runner.abort.signal,
        );
        if (runner.abort.signal.aborted || this.disposed) break;

        if (waitRes?.reason === 'timeout' || waitRes?.reason === 'input-required') {
          this.cancelSessionTurn(sessionId);
          await sleep(300);
        }

        const texts = extractAssistantTexts(waitRes?.output?.records || []);
        const replyText = texts.join('\n').trim();
        const latestMatch = this.store.getMatch(matchId);
        if (!latestMatch) break;
        if (!latestMatch.cursors) latestMatch.cursors = { red: 0, black: 0 };
        if (typeof waitRes?.state?.cursor === 'number') {
          latestMatch.cursors[seatKey] = waitRes.state.cursor;
        }

        if (latestMatch.game.history.length > beforePly) {
          latestMatch.misses[seatKey] = 0;
          const newestMove = latestMatch.game.history[latestMatch.game.history.length - 1];
          if (replyText) {
            this.store.appendChatter(latestMatch, {
              ply: newestMove?.no || latestMatch.game.history.length,
              side: SIDE_CN[seatKey === 'red' ? RED : BLACK],
              color: seatKey === 'red' ? RED : BLACK,
              personaName: seat.personaName || seat.label,
              modelLabel: seat.modelLabel || '',
              reasoningEffort: seat.reasoningEffort || '',
              notation: newestMove?.notation || '',
              text: replyText.slice(0, 500),
            });
          } else {
            this.store.saveMatch(latestMatch, 'turn-settled');
          }
          if (latestMatch.game.over || latestMatch.status === 'over') break;
          await sleep(latestMatch.settings.moveDelayMs || 1000);
        } else {
          if (latestMatch.game.over || latestMatch.status === 'over') break;
          if (latestMatch.status === 'paused' || runner.paused) {
            this.store.saveMatch(latestMatch, 'paused-midturn');
            continue;
          }
          latestMatch.misses[seatKey] = (latestMatch.misses[seatKey] || 0) + 1;
          if (replyText) {
            this.store.appendChatter(latestMatch, {
              ply: beforePly + 1,
              side: SIDE_CN[seatKey === 'red' ? RED : BLACK],
              color: seatKey === 'red' ? RED : BLACK,
              personaName: seat.personaName || seat.label,
              modelLabel: seat.modelLabel || '',
              reasoningEffort: seat.reasoningEffort || '',
              notation: '(未落子)',
              text: replyText.slice(0, 300),
            });
          }
          if (latestMatch.misses[seatKey] >= latestMatch.settings.maxMisses) {
            this.resign({
              matchId,
              loserColor: seatKey,
              reason: `${SIDE_CN[seatKey === 'red' ? RED : BLACK]}连续 ${latestMatch.misses[seatKey]} 次超时或未调用 xiangqi_move 落子判负`,
            });
            break;
          }
          this.store.saveMatch(latestMatch, 'miss-incremented');
          await sleep(600);
        }
      } catch (err) {
        if (runner.abort.signal.aborted || this.disposed) break;
        const latestMatch = this.store.getMatch(matchId);
        if (!latestMatch || latestMatch.game.over) break;
        latestMatch.misses[seatKey] = (latestMatch.misses[seatKey] || 0) + 1;
        this.logger?.warn?.(`[dsh-xiangqi] 机机对局回合异常 (${matchId}): ${err.message}`);
        if (latestMatch.misses[seatKey] >= latestMatch.settings.maxMisses) {
          this.resign({
            matchId,
            loserColor: seatKey,
            reason: `${SIDE_CN[seatKey === 'red' ? RED : BLACK]}调用异常或超时判负（${err.message}）`,
          });
          break;
        }
        this.store.saveMatch(latestMatch, 'turn-error');
        await sleep(1000);
      }
    }
  }

  /** 为客户端 UI 序列化对局详情（含棋盘与合法着法）。 */
  serializeMatch(match, { includeBoard = true } = {}) {
    if (!match) return null;
    const base = {
      id: match.id,
      mode: match.mode,
      title: summarizeTitle(match),
      status: match.status,
      seats: match.seats,
      settings: match.settings,
      misses: match.misses,
      chatter: match.chatter || [],
      createdAt: match.createdAt,
      updatedAt: match.updatedAt,
      plyCount: match.game?.history?.length || 0,
      turn: match.game?.turn || RED,
      turnCn: SIDE_CN[match.game?.turn || RED],
      over: !!match.game?.over,
      winner: match.game?.winner || null,
      reason: match.game?.reason || '',
      result: match.game?.result || '',
      pgn: exportPGN(match.game, summarizeTitle(match)),
    };
    if (includeBoard && match.game) {
      base.boardState = buildBoardPayload(match.game);
    }
    return base;
  }
}
