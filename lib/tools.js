/**
 * 象棋工具注册表（纯规则裁决，零本地搜索引擎、零评分泄露）。
 *
 * 使用 ctx.tools.register(def, { when }) 按会话隔离：
 * 仅当会话已绑定象棋对局，或者会话使用的 preset === 'xiangqi' 时可见，
 * 避免普通编程会话看到象棋工具、浪费 Token。
 */

import {
  RED,
  SIDE_CN,
  renderCompactBoard,
  positionStatus,
  listLegalMoves,
} from './rules.js';

const textOutput = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
};

function requireSessionId(exec) {
  const sid = exec?.agent?.session?.id;
  if (!sid) throw new Error('此工具必须在 DSH 会话内由 agent 调用。');
  return sid;
}

function formatBoardText(match) {
  const g = match.game;
  const pos = positionStatus(g.board, g.turn);
  const lines = [renderCompactBoard(g.board), ''];
  const redName = match.seats?.red?.personaName || match.seats?.red?.label || '红方';
  const blackName = match.seats?.black?.personaName || match.seats?.black?.label || '黑方';
  lines.push(`对局：${match.mode === 'ai-vs-ai' ? '机机对战' : '人机对战'} | 红方：${redName} | 黑方：${blackName}`);
  lines.push(`轮次：${SIDE_CN[g.turn]} | 已走手数：${g.history.length}${pos.check ? ' | 正被将军！' : ''}`);
  if (g.history.length) {
    const tail = g.history.slice(-6).map((h) => `${h.no}.${h.side} ${h.notation}${h.captured ? `(吃${h.captured})` : ''}`);
    lines.push('最近走法：' + tail.join('  '));
  }
  lines.push(`FEN：${g.fen}`);
  if (g.over) lines.push(`终局：${g.result}`);
  return lines.join('\n');
}

export function registerTools(ctx, { store, orchestrator, getService }) {
  const disposers = [];

  /** 仅在 xiangqi preset 会话或已绑定棋局的会话暴露象棋工具。 */
  const whenXiangqi = ({ agent }) => {
    const session = agent?.session;
    if (!session?.id) return false;
    if (store.isSessionBound(session.id)) return true;
    const presets = getService('agentPresets');
    if (presets && typeof presets.presetForSession === 'function') {
      try {
        return presets.presetForSession(session) === 'xiangqi';
      } catch {
        return false;
      }
    }
    return false;
  };

  const reg = (def, useWhen = true) => {
    const d = useWhen ? ctx.tools.register(def, { when: whenXiangqi }) : ctx.tools.register(def);
    disposers.push(d);
  };

  reg({
    name: 'xiangqi_new_game',
    description:
      '在当前会话开一盘新的中国象棋人机对局（纯规则引擎裁决，无本地搜索提示）。'
      + 'agent_color 指定 AI 执红或执黑，默认 black（玩家执红先行）。',
    parameters: {
      type: 'object',
      properties: {
        agent_color: {
          type: 'string',
          enum: ['red', 'black'],
          description: 'AI 执子颜色，默认 black。',
        },
        persona_id: {
          type: 'string',
          description: '可选，绑定到 dsh-soul-md 中的人设卡名称或 ID。',
        },
      },
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args, exec) {
      const sessionId = requireSessionId(exec);
      const res = await orchestrator.createHumanMatch({
        sessionId,
        createNewSession: false,
        agentColor: args.agent_color || 'black',
        personaId: args.persona_id || '',
        notifyAgent: false,
      });
      const match = res.match;
      const agentSeat = match.seats.red.sessionId === sessionId ? '红方' : '黑方';
      const playerSeat = agentSeat === '红方' ? '黑方' : '红方';
      const turnHint =
        (match.game.turn === RED && agentSeat === '红方') || (match.game.turn !== RED && agentSeat === '黑方')
          ? '现在轮到你（红方）先走，请思考后调用 xiangqi_move 落子。'
          : `玩家执${playerSeat}先行，请提示玩家走棋（UI 棋盘可直接点击，或在聊天发送中文记谱）。`;
      return {
        text: `已开新局（${match.id}）。你执${agentSeat}，玩家执${playerSeat}。\n\n${formatBoardText(match)}\n\n${turnHint}`,
      };
    },
    isConcurrencySafe: () => false,
  });

  reg({
    name: 'xiangqi_board',
    description: '查看当前会话绑定的象棋棋局状态、最新盘面、轮次、将军状态与最近走法（无引擎评分）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: textOutput,
    execute(_args, exec) {
      const sessionId = requireSessionId(exec);
      const binding = store.getBinding(sessionId);
      if (!binding) {
        throw new Error('当前会话尚未开启象棋对局。请先调用 xiangqi_new_game 开局，或在右侧「中国象棋」面板开局。');
      }
      return { text: formatBoardText(binding.match) };
    },
    isConcurrencySafe: () => true,
  });

  reg({
    name: 'xiangqi_legal_moves',
    description:
      '查询当前轮次的纯规则合法着法列表（中文记谱与坐标，按棋盘顺序返回，不含任何评分或强弱推荐）。'
      + '可选传 from（如 h7）或 piece（如 炮/马/车/C/N/R）过滤特定棋子的可走点。',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '可选，只查看该起点坐标（如 h7）的合法着法。' },
        piece: { type: 'string', description: '可选，按棋子名（炮/马/车/兵/帅）或代码过滤。' },
      },
      additionalProperties: false,
    },
    output: textOutput,
    execute(args, exec) {
      const sessionId = requireSessionId(exec);
      const binding = store.getBinding(sessionId);
      if (!binding) throw new Error('当前会话尚未开启象棋对局。');
      const { match } = binding;
      if (match.game.over) throw new Error('本局已结束，无合法着法。');

      const moves = listLegalMoves(match.game, { from: args.from, piece: args.piece });
      if (!moves.length) {
        return { text: '未匹配到合法着法（可能过滤条件无对应棋子，或已无子可动）。' };
      }
      const formatted = moves.map((m) => `${m.notation}(${m.coord}${m.captured ? '·吃' + m.captured : ''})`);
      return {
        text: `当前轮到${SIDE_CN[match.game.turn]}，共 ${moves.length} 步合法着法：\n${formatted.join('、')}`,
      };
    },
    isConcurrencySafe: () => true,
  });

  reg({
    name: 'xiangqi_move',
    description:
      '走一步中国象棋，由纯规则引擎强制校验合法性与三次长将禁手。move 可填中文记谱（如「炮二平五」）或起止坐标（如 h7e7）。'
      + '落子后界面 SVG 棋盘会自动同步，回复用户时无需重复手抄整张棋盘。',
    parameters: {
      type: 'object',
      properties: {
        move: { type: 'string', description: '中文记谱（如炮二平五）或四位坐标（如 h7e7）。' },
      },
      required: ['move'],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args, exec) {
      const sessionId = requireSessionId(exec);
      const binding = store.getBinding(sessionId);
      if (!binding) throw new Error('当前会话尚未开启象棋对局，请先调用 xiangqi_new_game。');

      const res = await orchestrator.makeMove({
        matchId: binding.matchId,
        move: args.move,
        actor: 'agent',
        callerSessionId: sessionId,
      });
      if (!res.ok) throw new Error(res.error);

      const { match, record, info } = res;
      const lines = [
        `${record.side}落子：${record.notation}（${record.coord}${record.captured ? `，吃${record.captured}` : ''}）`,
        '',
        formatBoardText(match),
      ];
      if (!match.game.over) {
        if (match.mode === 'human') {
          const agentSeat = binding.agentSeat || 'black';
          const nextIsAgent = (match.game.turn === RED ? 'red' : 'black') === agentSeat;
          lines.push(
            nextIsAgent
              ? '\n现在轮到你（AI）走棋，请思考后调用 xiangqi_move 落子。'
              : '\n现在轮到玩家走棋。请用符合人设的口吻回应玩家，无需手抄整张棋盘。',
          );
        } else {
          lines.push(`\n已记录落子，等待裁判轮转至${SIDE_CN[match.game.turn]}。`);
        }
      }
      return { text: lines.join('\n') };
    },
    isConcurrencySafe: () => false,
  });

  reg({
    name: 'xiangqi_undo',
    description: '在人机对战中悔棋回退指定步数（默认 1 步，机机对战不可用）。',
    parameters: {
      type: 'object',
      properties: {
        steps: { type: 'integer', minimum: 1, maximum: 6, description: '回退步数，默认 1。' },
      },
      additionalProperties: false,
    },
    output: textOutput,
    execute(args, exec) {
      const sessionId = requireSessionId(exec);
      const binding = store.getBinding(sessionId);
      if (!binding) throw new Error('当前会话尚未开启象棋对局。');
      const res = orchestrator.undo({ matchId: binding.matchId, steps: args.steps || 1 });
      if (!res.ok) throw new Error(res.error);
      return {
        text: `已回退 ${res.undone} 步（剩余悔棋次数：${res.remainingUndo}）。\n\n${formatBoardText(res.match)}`,
      };
    },
    isConcurrencySafe: () => false,
  });

  reg({
    name: 'xiangqi_resign',
    description: '认输并结束当前象棋对局。',
    parameters: {
      type: 'object',
      properties: {
        winner: { type: 'string', enum: ['red', 'black', 'agent', 'player'], description: '获胜方（可选）。' },
        reason: { type: 'string', description: '认输原因（可选）。' },
      },
      additionalProperties: false,
    },
    output: textOutput,
    execute(args, exec) {
      const sessionId = requireSessionId(exec);
      const binding = store.getBinding(sessionId);
      if (!binding) throw new Error('当前会话尚未开启象棋对局。');
      let winnerColor = null;
      if (args.winner === 'red' || args.winner === 'black') winnerColor = args.winner;
      else if (args.winner === 'agent') winnerColor = binding.agentSeat || 'black';
      else if (args.winner === 'player') winnerColor = (binding.agentSeat || 'black') === 'red' ? 'black' : 'red';

      const res = orchestrator.resign({
        matchId: binding.matchId,
        winnerColor,
        reason: args.reason || '认输',
      });
      if (!res.ok) throw new Error(res.error);
      return { text: `对局已结束：${res.match.game.result}\n总手数：${res.match.game.history.length}` };
    },
    isConcurrencySafe: () => false,
  });

  reg({
    name: 'xiangqi_match_control',
    description: '查询或控制机机双会话对战（查看状态、发起对局、暂停、恢复、终止）。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start_ai', 'pause', 'resume', 'stop'], description: '操作类型' },
        match_id: { type: 'string', description: '目标对局 ID（pause/resume/stop/status 可选）' },
        red_persona: { type: 'string', description: 'start_ai 时红方人设卡名称或 ID' },
        black_persona: { type: 'string', description: 'start_ai 时黑方人设卡名称或 ID' },
        red_session_id: { type: 'string', description: 'start_ai 时可选指定已有红方会话 ID' },
        black_session_id: { type: 'string', description: 'start_ai 时可选指定已有黑方会话 ID' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: textOutput,
    async execute(args, exec) {
      const sessionId = requireSessionId(exec);
      if (args.action === 'start_ai') {
        const res = await orchestrator.startAiMatch({
          red: args.red_session_id
            ? { sessionId: args.red_session_id, personaId: args.red_persona }
            : { createNew: true, personaId: args.red_persona },
          black: args.black_session_id
            ? { sessionId: args.black_session_id, personaId: args.black_persona }
            : { createNew: true, personaId: args.black_persona },
        });
        const m = res.match;
        return {
          text: `机机对战已开赛：${m.title}（${m.id}）\n红方会话：${m.seats.red.sessionId}\n黑方会话：${m.seats.black.sessionId}\n可在左侧「象棋大厅」实时观战。`,
        };
      }

      const targetId = args.match_id || store.getBinding(sessionId)?.matchId;
      if (args.action === 'status') {
        if (targetId) {
          const m = store.getMatch(targetId);
          if (!m) throw new Error(`未找到对局 ${targetId}`);
          return { text: formatBoardText(m) };
        }
        const list = store.listMatches().slice(0, 8);
        if (!list.length) return { text: '当前暂无任何象棋对局记录。' };
        return {
          text: list.map((m) => `- [${m.status}] ${m.id}: ${m.title || m.mode}（${m.game.history.length} 步）`).join('\n'),
        };
      }

      if (!targetId) throw new Error('请提供 match_id 或在已绑定的棋局会话中调用。');
      if (args.action === 'pause') {
        const r = orchestrator.pauseMatch(targetId);
        if (!r.ok) throw new Error(r.error);
        return { text: `对局 ${targetId} 已暂停。` };
      }
      if (args.action === 'resume') {
        const r = orchestrator.resumeMatch(targetId);
        if (!r.ok) throw new Error(r.error);
        return { text: `对局 ${targetId} 已恢复继续。` };
      }
      if (args.action === 'stop') {
        const r = orchestrator.stopMatch(targetId);
        if (!r.ok) throw new Error(r.error);
        return { text: `对局 ${targetId} 已中止。` };
      }
      throw new Error(`未知操作：${args.action}`);
    },
    isConcurrencySafe: () => false,
  });

  return () => {
    for (const d of disposers) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
  };
}
