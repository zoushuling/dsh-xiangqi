/**
 * 宿主传输层路由与 SSE 实时推送通道。
 *
 * 主通道（Desktop Electron + Web 通用）：
 *   通过 DSH 官方载体无关接口 `ctx.connection.fetch.register(...)` 注册 17 条精确 Fetch 路由，
 *   自动复用 DSH 浏览器会话认证、Host/Origin 信任边界以及 Desktop IPC / Web HTTP 桥接。
 *
 * 兼容回退：
 *   仅在无 `ctx.connection.fetch` 的精简测试环境回退到 `ctx.webServer.register`。
 */

import { exportPGN } from './rules.js';

const API_PREFIX = '/api/dsh-xiangqi';
const MAX_BODY = 128 * 1024;
const encoder = new TextEncoder();

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body ?? null), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

async function readJsonBody(request) {
  const raw = (await request.text()).trim();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY) {
    throw new Error('请求体超出限制');
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

function createExactHandlers({ store, personaBridge, orchestrator, logger }) {
  const sseStreams = new Set();
  const removeStream = (entry) => {
    sseStreams.delete(entry);
  };

  const broadcast = (chunkStr) => {
    const bytes = encoder.encode(chunkStr);
    for (const entry of [...sseStreams]) {
      if (entry.closed) {
        sseStreams.delete(entry);
        continue;
      }
      try {
        entry.controller.enqueue(bytes);
      } catch {
        entry.close();
      }
    }
  };

  const unsubStore = store.subscribe((event, payload) => {
    broadcast(`event: ${event}\ndata: ${JSON.stringify(payload || {})}\n\n`);
  });

  const heartbeat = setInterval(() => {
    broadcast(': ping\n\n');
  }, 20000);
  heartbeat.unref?.();

  const disposeSse = () => {
    clearInterval(heartbeat);
    unsubStore();
    for (const entry of [...sseStreams]) {
      entry.close();
    }
    sseStreams.clear();
  };

  const wrap = (fn) => async (request) => {
    try {
      return await fn(request);
    } catch (err) {
      logger?.warn?.(`[dsh-xiangqi] 路由错误: ${err?.message || err}`);
      return jsonResponse(500, { ok: false, error: err?.message || String(err) });
    }
  };

  const routes = [
    {
      path: `${API_PREFIX}/events`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let entry = null;
        const stream = new ReadableStream({
          start(controller) {
            entry = {
              controller,
              closed: false,
              close() {
                if (this.closed) return;
                this.closed = true;
                removeStream(this);
                try {
                  controller.close();
                } catch {
                  /* stream already closed */
                }
              },
            };
            sseStreams.add(entry);
            try {
              controller.enqueue(encoder.encode(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`));
            } catch {
              entry.close();
            }
            if (request?.signal) {
              if (request.signal.aborted) {
                entry.close();
              } else {
                request.signal.addEventListener('abort', () => entry?.close(), { once: true });
              }
            }
          },
          cancel() {
            entry?.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
          },
        });
      },
    },
    {
      path: `${API_PREFIX}/state`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const url = new URL(request.url, 'http://dsh.internal');
        const sessionId = url.searchParams.get('sessionId') || '';
        const binding = sessionId ? store.getBinding(sessionId) : null;
        const matches = store
          .listMatches()
          .map((m) => orchestrator.serializeMatch(m, { includeBoard: false }));
        const personasInfo = personaBridge.listPersonas();
        const wsInfo = orchestrator.listWorkspaces();
        return jsonResponse(200, {
          ok: true,
          sessionId,
          currentMatch: binding ? orchestrator.serializeMatch(binding.match, { includeBoard: true }) : null,
          binding: binding ? { matchId: binding.matchId, seat: binding.seat, agentSeat: binding.agentSeat } : null,
          matches,
          provider: personasInfo.provider,
          personas: personasInfo.personas,
          workspaces: wsInfo.workspaces,
          defaultWorkspaceId: wsInfo.defaultWorkspaceId,
        });
      }),
    },
    {
      path: `${API_PREFIX}/models`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async () => {
        const modelsInfo = await orchestrator.listModels();
        return jsonResponse(200, { ok: true, ...modelsInfo });
      }),
    },
    {
      path: `${API_PREFIX}/workspaces`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async () => {
        const wsInfo = orchestrator.listWorkspaces();
        return jsonResponse(200, { ok: true, ...wsInfo });
      }),
    },
    {
      path: `${API_PREFIX}/matches`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async () => {
        const matches = store
          .listMatches()
          .map((m) => orchestrator.serializeMatch(m, { includeBoard: false }));
        return jsonResponse(200, { ok: true, matches });
      }),
    },
    {
      path: `${API_PREFIX}/match`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const url = new URL(request.url, 'http://dsh.internal');
        const matchId = url.searchParams.get('matchId') || '';
        const m = store.getMatch(matchId);
        if (!m) return jsonResponse(404, { ok: false, error: '未找到棋局' });
        return jsonResponse(200, { ok: true, match: orchestrator.serializeMatch(m, { includeBoard: true }) });
      }),
    },
    {
      path: `${API_PREFIX}/match/export`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const url = new URL(request.url, 'http://dsh.internal');
        const matchId = url.searchParams.get('matchId') || '';
        const m = store.getMatch(matchId);
        if (!m) return jsonResponse(404, { ok: false, error: '未找到棋局' });
        return jsonResponse(200, { ok: true, pgn: exportPGN(m.game, m.title) });
      }),
    },
    {
      path: `${API_PREFIX}/sessions`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async () => {
        const list = await orchestrator.listSessions();
        return jsonResponse(200, { ok: true, ...list });
      }),
    },
    {
      path: `${API_PREFIX}/personas`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: wrap(async () => {
        const info = personaBridge.listPersonas();
        return jsonResponse(200, { ok: true, ...info });
      }),
    },
    {
      path: `${API_PREFIX}/personas/seed`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const seeded = await personaBridge.seedXiangqiPersonas({ overwrite: !!body.overwrite });
        const info = personaBridge.listPersonas();
        return jsonResponse(200, { ok: true, seeded, ...info });
      }),
    },
    {
      path: `${API_PREFIX}/human/new`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const result = await orchestrator.createHumanMatch({
          sessionId: body.sessionId || '',
          createNewSession: !!body.createNewSession,
          agentColor: body.agentColor || 'black',
          personaId: body.personaId || '',
          workspaceId: body.workspaceId || '',
          modelSelection: body.modelSelection || null,
          maxUndo: body.maxUndo ?? 3,
          notifyAgent: body.notifyAgent !== false,
        });
        return jsonResponse(200, {
          ok: true,
          sessionId: result.sessionId,
          match: orchestrator.serializeMatch(result.match, { includeBoard: true }),
        });
      }),
    },
    {
      path: `${API_PREFIX}/match/move`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const resMove = await orchestrator.makeMove({
          matchId: body.matchId || '',
          move: body.move,
          actor: 'ui',
        });
        if (!resMove.ok) return jsonResponse(400, resMove);
        return jsonResponse(200, {
          ok: true,
          agentNotified: resMove.agentNotified,
          match: orchestrator.serializeMatch(resMove.match, { includeBoard: true }),
        });
      }),
    },
    {
      path: `${API_PREFIX}/match/undo`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const resUndo = orchestrator.undo({
          matchId: body.matchId || '',
          steps: Number(body.steps) || 1,
        });
        if (!resUndo.ok) return jsonResponse(400, resUndo);
        return jsonResponse(200, {
          ok: true,
          undone: resUndo.undone,
          remainingUndo: resUndo.remainingUndo,
          match: orchestrator.serializeMatch(resUndo.match, { includeBoard: true }),
        });
      }),
    },
    {
      path: `${API_PREFIX}/match/resign`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const resResign = orchestrator.resign({
          matchId: body.matchId || '',
          winnerColor: body.winnerColor || null,
          loserColor: body.loserColor || null,
          reason: body.reason || '玩家认输',
        });
        if (!resResign.ok) return jsonResponse(400, resResign);
        return jsonResponse(200, {
          ok: true,
          match: orchestrator.serializeMatch(resResign.match, { includeBoard: true }),
        });
      }),
    },
    {
      path: `${API_PREFIX}/match/delete`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const r = orchestrator.deleteMatch(body.matchId || '');
        if (!r.ok) return jsonResponse(404, r);
        return jsonResponse(200, r);
      }),
    },
    {
      path: `${API_PREFIX}/ai-match/start`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const result = await orchestrator.startAiMatch({
          red: body.red || { createNew: true },
          black: body.black || { createNew: true },
          workspaceId: body.workspaceId || '',
          turnTimeoutMs: body.turnTimeoutMs,
          maxMisses: body.maxMisses,
          maxPlies: body.maxPlies,
          moveDelayMs: body.moveDelayMs,
          title: body.title || '',
        });
        return jsonResponse(200, {
          ok: true,
          match: orchestrator.serializeMatch(result.match, { includeBoard: true }),
        });
      }),
    },
    {
      path: `${API_PREFIX}/ai-match/control`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (request) => {
        const body = await readJsonBody(request);
        const matchId = body.matchId || '';
        const action = body.action || '';
        if (action !== 'pause' && action !== 'resume' && action !== 'stop') {
          return jsonResponse(400, { ok: false, error: `未知机机控制动作: ${action}` });
        }
        const r =
          action === 'pause'
            ? orchestrator.pauseMatch(matchId)
            : action === 'resume'
              ? orchestrator.resumeMatch(matchId)
              : orchestrator.stopMatch(matchId);
        if (!r.ok) return jsonResponse(400, r);
        return jsonResponse(200, { ok: true, match: orchestrator.serializeMatch(r.match, { includeBoard: true }) });
      }),
    },
  ];

  return { routes, disposeSse };
}

/**
 * 通过 DSH 载体无关 `ctx.connection.fetch.register` 注册全部精确 Fetch 路由（Web + Desktop 通用）。
 */
export function registerFetchRoutes(ctx, deps) {
  const fetchReg = ctx?.connection?.fetch;
  if (!fetchReg || typeof fetchReg.register !== 'function') {
    deps?.logger?.warn?.('[dsh-xiangqi] connection.fetch.register 不可用，前端面板接口将无法访问');
    return () => {};
  }

  const { routes, disposeSse } = createExactHandlers(deps);
  const routeDisposers = routes.map((route) => fetchReg.register(route));

  return () => {
    disposeSse();
    for (const d of routeDisposers.splice(0)) {
      try {
        if (typeof d === 'function') void d();
      } catch {
        /* ignore */
      }
    }
  };
}

/**
 * 兼容入口：优先使用 `ctx.connection.fetch.register`，无 connection 时回退到 `ctx.webServer.register`。
 */
export function registerRoutes(ctx, deps) {
  if (ctx?.connection?.fetch && typeof ctx.connection.fetch.register === 'function') {
    return registerFetchRoutes(ctx, deps);
  }
  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    deps?.logger?.warn?.('[dsh-xiangqi] connection.fetch 与 webServer 均不可用，前端面板接口将无法访问');
    return () => {};
  }

  const { routes, disposeSse } = createExactHandlers(deps);
  const routeMap = new Map(routes.map((r) => [r.path, r]));

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = req.method || 'GET';
      const entry = routeMap.get(url.pathname);
      if (!entry || !entry.methods.includes(method)) {
        const text = JSON.stringify({ ok: false, error: `未知接口 ${method} ${url.pathname}` });
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(text);
        return;
      }

      const abort = new AbortController();
      res.on?.('close', () => {
        if (!res.writableEnded) abort.abort();
      });

      const chunks = [];
      let size = 0;
      await new Promise((resolve, reject) => {
        req.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY) {
            reject(new Error('请求体超出限制'));
            req.destroy?.();
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', resolve);
        req.on('error', reject);
      });

      const bodyBuf = chunks.length ? Buffer.concat(chunks) : undefined;
      const webReq = new Request(url, {
        method,
        headers: req.headers || {},
        ...(method !== 'GET' && method !== 'HEAD' && bodyBuf ? { body: bodyBuf } : {}),
        signal: abort.signal,
      });

      const response = await entry.fetch(webReq);
      const resHeaders = Object.fromEntries(response.headers.entries());
      res.writeHead(response.status, resHeaders);
      if (!response.body) {
        res.end();
        return;
      }
      for await (const chunk of response.body) {
        if (abort.signal.aborted) break;
        res.write(chunk);
      }
      res.end();
    } catch (err) {
      deps?.logger?.warn?.(`[dsh-xiangqi] HTTP 路由错误: ${err?.message || err}`);
      try {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      } catch {
        /* ignore */
      }
    }
  };

  const disposeRoute = webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler,
  });

  return () => {
    disposeSse();
    if (typeof disposeRoute === 'function') disposeRoute();
  };
}
