/**
 * 宿主 HTTP 路由与 SSE 实时推送通道（prefix: /api/dsh-xiangqi, auth: required）。
 */

import { exportPGN } from './rules.js';

const API_PREFIX = '/api/dsh-xiangqi';
const MAX_BODY = 128 * 1024;

function sendJson(res, code, body) {
  const text = JSON.stringify(body ?? null);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体超出限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function registerRoutes(ctx, { store, personaBridge, orchestrator, logger }) {
  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    logger?.warn?.('[dsh-xiangqi] webServer.register 不可用，前端面板接口将无法访问');
    return () => {};
  }

  const sseClients = new Set();
  const removeSseClient = (res) => {
    sseClients.delete(res);
  };
  const unsubStore = store.subscribe((event, payload) => {
    const data = `event: ${event}\ndata: ${JSON.stringify(payload || {})}\n\n`;
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  const heartbeat = setInterval(() => {
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 20000);
  heartbeat.unref?.();

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = req.method || 'GET';

      if (method === 'GET' && pathname === `${API_PREFIX}/events`) {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        sseClients.add(res);
        const onClose = () => removeSseClient(res);
        req.on('close', onClose);
        res.on('close', onClose);
        res.on('error', onClose);
        return;
      }

      if (method === 'GET' && pathname === `${API_PREFIX}/state`) {
        const sessionId = url.searchParams.get('sessionId') || '';
        const binding = sessionId ? store.getBinding(sessionId) : null;
        const matches = store
          .listMatches()
          .map((m) => orchestrator.serializeMatch(m, { includeBoard: false }));
        const personasInfo = personaBridge.listPersonas();
        const wsInfo = orchestrator.listWorkspaces();
        return sendJson(res, 200, {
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
      }

      if (method === 'GET' && pathname === `${API_PREFIX}/models`) {
        const modelsInfo = await orchestrator.listModels();
        return sendJson(res, 200, { ok: true, ...modelsInfo });
      }

      if (method === 'GET' && pathname === `${API_PREFIX}/workspaces`) {
        const wsInfo = orchestrator.listWorkspaces();
        return sendJson(res, 200, { ok: true, ...wsInfo });
      }

      if (method === 'GET' && pathname === `${API_PREFIX}/matches`) {
        const matches = store
          .listMatches()
          .map((m) => orchestrator.serializeMatch(m, { includeBoard: false }));
        return sendJson(res, 200, { ok: true, matches });
      }

      const matchDetail = pathname.match(/^\/api\/dsh-xiangqi\/matches\/([^/]+)$/);
      if (method === 'GET' && matchDetail) {
        const m = store.getMatch(decodeURIComponent(matchDetail[1]));
        if (!m) return sendJson(res, 404, { ok: false, error: '未找到棋局' });
        return sendJson(res, 200, { ok: true, match: orchestrator.serializeMatch(m, { includeBoard: true }) });
      }
      if (method === 'DELETE' && matchDetail) {
        const r = orchestrator.deleteMatch(decodeURIComponent(matchDetail[1]));
        if (!r.ok) return sendJson(res, 404, r);
        return sendJson(res, 200, r);
      }

      const deleteMatchPost = pathname.match(/^\/api\/dsh-xiangqi\/matches\/([^/]+)\/delete$/);
      if (method === 'POST' && deleteMatchPost) {
        const r = orchestrator.deleteMatch(decodeURIComponent(deleteMatchPost[1]));
        if (!r.ok) return sendJson(res, 404, r);
        return sendJson(res, 200, r);
      }

      if (method === 'GET' && pathname === `${API_PREFIX}/sessions`) {
        const list = await orchestrator.listSessions();
        return sendJson(res, 200, { ok: true, ...list });
      }

      if (method === 'GET' && pathname === `${API_PREFIX}/personas`) {
        const info = personaBridge.listPersonas();
        return sendJson(res, 200, { ok: true, ...info });
      }

      if (method === 'POST' && pathname === `${API_PREFIX}/personas/seed`) {
        const body = await readBody(req);
        const seeded = await personaBridge.seedXiangqiPersonas({ overwrite: !!body.overwrite });
        const info = personaBridge.listPersonas();
        return sendJson(res, 200, { ok: true, seeded, ...info });
      }

      if (method === 'POST' && pathname === `${API_PREFIX}/human/new`) {
        const body = await readBody(req);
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
        return sendJson(res, 200, {
          ok: true,
          sessionId: result.sessionId,
          match: orchestrator.serializeMatch(result.match, { includeBoard: true }),
        });
      }

      const moveMatch = pathname.match(/^\/api\/dsh-xiangqi\/matches\/([^/]+)\/move$/);
      if (method === 'POST' && moveMatch) {
        const body = await readBody(req);
        const resMove = await orchestrator.makeMove({
          matchId: decodeURIComponent(moveMatch[1]),
          move: body.move,
          actor: 'ui',
        });
        if (!resMove.ok) return sendJson(res, 400, resMove);
        return sendJson(res, 200, {
          ok: true,
          agentNotified: resMove.agentNotified,
          match: orchestrator.serializeMatch(resMove.match, { includeBoard: true }),
        });
      }

      const undoMatch = pathname.match(/^\/api\/dsh-xiangqi\/matches\/([^/]+)\/undo$/);
      if (method === 'POST' && undoMatch) {
        const body = await readBody(req);
        const resUndo = orchestrator.undo({
          matchId: decodeURIComponent(undoMatch[1]),
          steps: Number(body.steps) || 1,
        });
        if (!resUndo.ok) return sendJson(res, 400, resUndo);
        return sendJson(res, 200, {
          ok: true,
          undone: resUndo.undone,
          remainingUndo: resUndo.remainingUndo,
          match: orchestrator.serializeMatch(resUndo.match, { includeBoard: true }),
        });
      }

      const resignMatch = pathname.match(/^\/api\/dsh-xiangqi\/matches\/([^/]+)\/resign$/);
      if (method === 'POST' && resignMatch) {
        const body = await readBody(req);
        const resResign = orchestrator.resign({
          matchId: decodeURIComponent(resignMatch[1]),
          winnerColor: body.winnerColor || null,
          loserColor: body.loserColor || null,
          reason: body.reason || '玩家认输',
        });
        if (!resResign.ok) return sendJson(res, 400, resResign);
        return sendJson(res, 200, {
          ok: true,
          match: orchestrator.serializeMatch(resResign.match, { includeBoard: true }),
        });
      }

      const exportMatch = pathname.match(/^\/api\/dsh-xiangqi\/matches\/([^/]+)\/export$/);
      if (method === 'GET' && exportMatch) {
        const m = store.getMatch(decodeURIComponent(exportMatch[1]));
        if (!m) return sendJson(res, 404, { ok: false, error: '未找到棋局' });
        return sendJson(res, 200, { ok: true, pgn: exportPGN(m.game, m.title) });
      }

      if (method === 'POST' && pathname === `${API_PREFIX}/ai-match/start`) {
        const body = await readBody(req);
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
        return sendJson(res, 200, {
          ok: true,
          match: orchestrator.serializeMatch(result.match, { includeBoard: true }),
        });
      }

      const aiCtrl = pathname.match(/^\/api\/dsh-xiangqi\/ai-match\/([^/]+)\/(pause|resume|stop)$/);
      if (method === 'POST' && aiCtrl) {
        const matchId = decodeURIComponent(aiCtrl[1]);
        const action = aiCtrl[2];
        const r =
          action === 'pause'
            ? orchestrator.pauseMatch(matchId)
            : action === 'resume'
              ? orchestrator.resumeMatch(matchId)
              : orchestrator.stopMatch(matchId);
        if (!r.ok) return sendJson(res, 400, r);
        return sendJson(res, 200, { ok: true, match: orchestrator.serializeMatch(r.match, { includeBoard: true }) });
      }

      return sendJson(res, 404, { ok: false, error: `未知接口 ${method} ${pathname}` });
    } catch (err) {
      logger?.warn?.(`[dsh-xiangqi] HTTP 路由错误: ${err.message}`);
      try {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      } catch {
        /* ignore */
      }
    }
  };

  const disposeRoute = webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler,
  });

  return () => {
    clearInterval(heartbeat);
    unsubStore();
    for (const res of [...sseClients]) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    sseClients.clear();
    if (typeof disposeRoute === 'function') disposeRoute();
  };
}
