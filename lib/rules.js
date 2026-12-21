/**
 * 纯规则象棋裁决与表示层（零搜索引擎依赖）。
 *
 * 直接通过 createRequire 加载包内 ./engine.js 作为唯一规则真相；
 * 不包含 ai.js / book.js，也不向模型暴露任何引擎评分或候选排序。
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ENGINE_PATH = path.resolve(__dirname, './engine.js');

require(ENGINE_PATH);
export const Eng = globalThis.ChessEngine;
if (!Eng) throw new Error(`未能从 ${ENGINE_PATH} 加载 ChessEngine`);

export const RED = Eng.RED;
export const BLACK = Eng.BLACK;
export const SIDE_CN = { r: '红方', b: '黑方' };
export const LONG_CHECK_REPEAT = 3;

const FILES = 'abcdefghi'.split('');
const CN_DIGITS = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
};

/** 规范化走法文本，保留对中文记谱和坐标的宽容匹配。 */
export function normalizeMoveInput(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[０-９]/g, (ch) => CN_DIGITS[ch] || ch)
    .replace(/[，、；;]/g, ' ')
    .replace(/\s+/g, '')
    .replace(/[吃+]+$/g, '')
    .trim();
}

export function normalizeNotationKey(text) {
  return normalizeMoveInput(text)
    .replace(/馬/g, '马')
    .replace(/傌/g, '马')
    .replace(/俥/g, '车')
    .replace(/車/g, '车')
    .replace(/砲/g, '炮')
    .replace(/帥/g, '帅')
    .replace(/將/g, '将');
}

export function squareToCoord(r, c) {
  return String.fromCharCode(97 + c) + String(r);
}

export function coordToSquare(sq) {
  if (typeof sq !== 'string' || sq.length !== 2) return null;
  const c = sq.toLowerCase().charCodeAt(0) - 97;
  const r = Number(sq[1]);
  if (!Number.isInteger(c) || !Number.isInteger(r) || c < 0 || c > 8 || r < 0 || r > 9) return null;
  return { r, c };
}

export function createInitialGame() {
  const parsed = Eng.parseFEN(Eng.START_FEN);
  return {
    board: parsed.board,
    turn: RED,
    fen: Eng.toFEN(parsed.board, RED),
    history: [], // [{ no, side, color, notation, coord, from, to, piece, captured, check, preFen }]
    over: false,
    winner: null, // 'r' | 'b' | 'draw' | null
    reason: '',
    result: '',
    startedAt: new Date().toISOString(),
  };
}

export function restoreGameBoard(game) {
  if (!game) return null;
  if (game.fen) {
    const parsed = Eng.parseFEN(game.fen);
    game.board = parsed.board;
    game.turn = parsed.turn;
  }
  return game;
}

/**
 * 精简文本棋盘（仅结构与坐标，无任何局面评估分数）。
 * 红方在下（行 7-9），黑方在上（行 0-2）。
 */
export function renderCompactBoard(board) {
  const lines = ['     ' + FILES.map((f) => f + ' ').join('')];
  for (let r = 0; r < 10; r++) {
    let line = String(r).padStart(2, ' ') + '   ';
    for (let c = 0; c < 9; c++) {
      const p = board[r][c];
      line += p ? Eng.PIECE_NAME[p.type][p.color === RED ? 0 : 1] + ' ' : '· ';
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}

/** 计算局面将军、合法步数与终局状态。 */
export function positionStatus(board, turn) {
  const gs = Eng.gameStatus(board, turn);
  const king = Eng.findKing(board, turn);
  const check = !!(king && Eng.isAttacked(board, king.r, king.c, turn === RED ? BLACK : RED));
  return {
    status: gs.status,
    movesCount: gs.moves.length,
    check,
    kingSquare: king ? { r: king.r, c: king.c, coord: squareToCoord(king.r, king.c) } : null,
  };
}

/** 移植自 js/game.js：判断走子后是否构成三次重复将军禁手。 */
export function givesRepeatedCheck(game, move) {
  const nb = Eng.makeMove(game.board, move);
  const nextTurn = game.turn === RED ? BLACK : RED;
  const king = Eng.findKing(nb, nextTurn);
  if (!king || !Eng.isAttacked(nb, king.r, king.c, game.turn)) return false;
  const fenAfter = Eng.toFEN(nb, nextTurn);
  let seen = 0;
  for (const h of game.history || []) {
    if (h.preFen === fenAfter) {
      seen++;
      if (seen >= LONG_CHECK_REPEAT - 1) return true;
    }
  }
  return false;
}

/** 列出当前回合全部合法着法（已剔除长将禁手），按棋盘顺序返回（绝不做启发式排序/评分）。 */
export function listLegalMoves(game, filter = {}) {
  const board = game.board;
  const turn = game.turn;
  const rawLegal = Eng.legalMoves(board, turn);
  const fromSq = filter.from ? coordToSquare(String(filter.from).trim()) : null;
  const pieceFilter = filter.piece ? normalizeNotationKey(String(filter.piece)) : '';

  const list = [];
  for (const m of rawLegal) {
    if (givesRepeatedCheck(game, m)) continue;
    const coord = Eng.moveToCoord(m);
    const notation = Eng.notation(board, m);
    const pieceName = Eng.PIECE_NAME[m.piece][m.color === RED ? 0 : 1];
    if (fromSq && (m.fr !== fromSq.r || m.fc !== fromSq.c)) continue;
    if (pieceFilter && pieceName !== pieceFilter && m.piece !== filter.piece.toUpperCase()) continue;
    list.push({
      move: m,
      coord,
      from: coord.slice(0, 2),
      to: coord.slice(2, 4),
      notation,
      piece: m.piece,
      pieceName,
      captured: m.captured ? Eng.PIECE_NAME[m.captured][m.color === RED ? 1 : 0] : '',
    });
  }
  return list;
}

/** 将输入着法解析为合法着法。 */
export function resolveMove(game, input) {
  const table = listLegalMoves(game);
  const raw = normalizeMoveInput(input);
  const coordLike = raw.replace(/[-_>→]/g, '').toLowerCase();
  if (/^[a-i][0-9][a-i][0-9]$/.test(coordLike)) {
    const hit = table.find((item) => item.coord === coordLike);
    if (hit) return { item: hit, table, repeatBlocked: false };
    // 检查是否因为长将禁手被过滤
    const allLegal = Eng.legalMoves(game.board, game.turn);
    const rawMatch = allLegal.find((m) => Eng.moveToCoord(m) === coordLike);
    if (rawMatch && givesRepeatedCheck(game, rawMatch)) {
      return { item: null, table, repeatBlocked: true };
    }
  }

  const key = normalizeNotationKey(input);
  const hit = table.find((item) => normalizeNotationKey(item.notation) === key);
  if (hit) return { item: hit, table, repeatBlocked: false };

  return { item: null, table, repeatBlocked: false };
}

/** 在给定对局对象上执行一步合法落子（纯规则裁决，返回结构化结果）。 */
export function applyMoveToGame(game, input) {
  if (!game || game.over) {
    return { ok: false, error: '本局已经结束，无法继续走子。' };
  }
  const { item, table, repeatBlocked } = resolveMove(game, input);
  if (repeatBlocked) {
    return {
      ok: false,
      error: `走法「${input}」构成三次重复将军（长将禁手），规则禁止。请换一步走法。`,
    };
  }
  if (!item) {
    const sample = table.slice(0, 8).map((t) => `${t.notation}(${t.coord})`).join('、');
    return {
      ok: false,
      error: `走法「${input}」不合法。当前${SIDE_CN[game.turn]}可走示例：${sample || '无'}。请调用 xiangqi_legal_moves 查看完整合法着法。`,
    };
  }

  const mover = game.turn;
  const preFen = Eng.toFEN(game.board, mover);
  const nextBoard = Eng.makeMove(game.board, item.move);
  const nextTurn = mover === RED ? BLACK : RED;
  const nextPos = positionStatus(nextBoard, nextTurn);
  const no = game.history.length + 1;

  game.board = nextBoard;
  game.turn = nextTurn;
  game.fen = Eng.toFEN(nextBoard, nextTurn);
  const record = {
    no,
    side: SIDE_CN[mover],
    color: mover,
    notation: item.notation,
    coord: item.coord,
    from: item.from,
    to: item.to,
    piece: item.piece,
    captured: item.captured,
    check: item.notation.endsWith('+'),
    preFen,
  };
  game.history.push(record);

  if (nextPos.status === 'checkmate' || nextPos.status === 'stalemate') {
    game.over = true;
    game.winner = mover;
    game.reason = nextPos.status === 'checkmate' ? '将死' : '困毙';
    game.result = `${SIDE_CN[mover]}以「${item.notation}」${game.reason}对手，${SIDE_CN[mover]}胜。`;
  } else if (listLegalMoves(game).length === 0) {
    game.over = true;
    game.winner = mover;
    game.reason = nextPos.check ? '将死' : '困毙';
    game.result = `${SIDE_CN[mover]}以「${item.notation}」${game.reason}对手，${SIDE_CN[mover]}胜。`;
  } else {
    let repeatCount = 1;
    for (const h of game.history) {
      if (h.preFen === game.fen) repeatCount += 1;
    }
    if (repeatCount >= 3) {
      game.over = true;
      game.winner = 'draw';
      game.reason = '三次重复局面和棋';
      game.result = '双方三次重复同一局面，裁定和棋。';
    }
  }

  return { ok: true, record, info: nextPos };
}

/** 悔棋回退 steps 步（恢复至对应历史 preFen）。 */
export function undoMovesInGame(game, steps = 1) {
  if (!game || game.over) {
    return { ok: false, error: '当前对局已结束或未开始，不能悔棋。' };
  }
  if (!game.history.length) {
    return { ok: false, error: '棋局尚未开始走子，无可悔棋步数。' };
  }
  const n = Math.max(1, Math.min(Number(steps) || 1, game.history.length));
  const removed = game.history.splice(game.history.length - n, n);
  const parsed = Eng.parseFEN(removed[0].preFen);
  game.board = parsed.board;
  game.turn = parsed.turn;
  game.fen = removed[0].preFen;
  game.over = false;
  game.winner = null;
  game.reason = '';
  game.result = '';
  return { ok: true, undone: removed.length, removed };
}

/** 导出中文棋谱 + FEN 序列。 */
export function exportPGN(game, title = 'AI 对话象棋 (DSH)') {
  if (!game) return '';
  const lines = [`[对局记录] ${title}`];
  const moves = [];
  for (let i = 0; i < game.history.length; i++) {
    const h = game.history[i];
    const round = Math.floor(i / 2) + 1;
    const side = h.color === RED ? '红' : '黑';
    moves.push(`${round}. ${side} ${h.notation} (${h.coord})`);
  }
  lines.push(moves.join('  ') || '（尚无走法）');
  if (game.over) lines.push(`结果：${game.result || '已结束'}`);
  lines.push('');
  lines.push('FEN 序列：');
  game.history.forEach((h, i) => {
    const nextFen = i + 1 < game.history.length ? game.history[i + 1].preFen : game.fen;
    lines.push(`${i + 1}. ${nextFen}`);
  });
  lines.push(`当前 FEN：${game.fen}`);
  return lines.join('\n');
}

/** 构造前端 SVG 棋盘与交互所需的完整状态快照。 */
export function buildBoardPayload(game) {
  if (!game) return null;
  const pos = positionStatus(game.board, game.turn);
  const legalByFrom = {};
  if (!game.over) {
    for (const item of listLegalMoves(game)) {
      if (!legalByFrom[item.from]) legalByFrom[item.from] = [];
      legalByFrom[item.from].push({ to: item.to, coord: item.coord, notation: item.notation, captured: item.captured });
    }
  }
  const boardCells = [];
  for (let r = 0; r < 10; r++) {
    const row = [];
    for (let c = 0; c < 9; c++) {
      const p = game.board[r][c];
      row.push(p ? {
        type: p.type,
        color: p.color,
        label: Eng.PIECE_NAME[p.type][p.color === RED ? 0 : 1],
      } : null);
    }
    boardCells.push(row);
  }
  const lastMove = game.history.length ? game.history[game.history.length - 1] : null;
  return {
    fen: game.fen,
    turn: game.turn,
    turnCn: SIDE_CN[game.turn],
    over: game.over,
    winner: game.winner,
    reason: game.reason,
    result: game.result,
    check: pos.check,
    kingInCheck: pos.check && pos.kingSquare ? pos.kingSquare.coord : null,
    plyCount: game.history.length,
    board: boardCells,
    lastMove: lastMove ? {
      from: lastMove.from,
      to: lastMove.to,
      coord: lastMove.coord,
      notation: lastMove.notation,
      color: lastMove.color,
      captured: lastMove.captured,
    } : null,
    legalByFrom,
    history: game.history.map((h) => ({
      no: h.no,
      side: h.side,
      color: h.color,
      notation: h.notation,
      coord: h.coord,
      captured: h.captured,
      check: h.check,
    })),
  };
}
