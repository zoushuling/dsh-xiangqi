/**
 * 斜杠命令：/xiangqi（官方「一个操作、两个调用方」模式，与工具/UI 共享同一 Host 方法）。
 */

import { exportPGN, renderCompactBoard, SIDE_CN } from './rules.js';

export function registerCommands(ctx, { store, orchestrator }) {
  const cmds = ctx?.commands;
  if (!cmds || typeof cmds.register !== 'function') return () => {};

  const dispose = cmds.register({
    name: 'xiangqi',
    description: '中国象棋：/xiangqi new [red|black] [人设] · move <着法> · board · undo · resign · export',
    async handler(inv) {
      const sessionId = inv?.agent?.session?.id;
      const raw = String(inv?.rawInput || '').trim();
      const [sub = 'help', ...rest] = raw.split(/\s+/).filter(Boolean);
      const arg = rest.join(' ').trim();

      if (sub === 'help' || !sub) {
        return {
          kind: 'success',
          text: [
            '### /xiangqi 命令说明',
            '- `/xiangqi new [black|red] [人设名]`：在当前会话开新局（默认 AI 执黑）',
            '- `/xiangqi move <炮二平五|h7e7>`：人类落子并自动通知 AI 应对',
            '- `/xiangqi board`：查看当前盘面',
            '- `/xiangqi undo [步数]`：悔棋',
            '- `/xiangqi resign`：认输',
            '- `/xiangqi export`：导出中文棋谱与 FEN',
          ].join('\n'),
        };
      }

      if (!sessionId) {
        return { kind: 'error', text: '请在具体会话内执行 /xiangqi 命令。' };
      }

      if (sub === 'new') {
        const parts = rest;
        let agentColor = 'black';
        let personaParts = parts;
        if (parts[0] === 'red' || parts[0] === 'black') {
          agentColor = parts[0];
          personaParts = parts.slice(1);
        }
        const r = await orchestrator.createHumanMatch({
          sessionId,
          createNewSession: false,
          agentColor,
          personaId: personaParts.join(' '),
          notifyAgent: true,
        });
        return {
          kind: 'success',
          text: `已开启新局：${r.match.title}\n\n${renderCompactBoard(r.match.game.board)}`,
        };
      }

      const binding = store.getBinding(sessionId);
      if (!binding) {
        return { kind: 'error', text: '当前会话尚未开局，请先运行 `/xiangqi new` 或在右侧栏打开棋盘开局。' };
      }

      if (sub === 'board') {
        const g = binding.match.game;
        return {
          kind: 'success',
          text: `轮到：${SIDE_CN[g.turn]}（第 ${g.history.length} 手）\n\n${renderCompactBoard(g.board)}`,
        };
      }

      if (sub === 'move') {
        if (!arg) return { kind: 'error', text: '用法：/xiangqi move <炮二平五 或 h7e7>' };
        const res = await orchestrator.makeMove({
          matchId: binding.matchId,
          move: arg,
          actor: 'command',
          callerSessionId: sessionId,
        });
        if (!res.ok) return { kind: 'error', text: res.error };
        return {
          kind: 'success',
          text: `已落子：${res.record.notation}（${res.record.coord}）${res.agentNotified ? '，已通知 AI 应对。' : ''}`,
        };
      }

      if (sub === 'undo') {
        const res = orchestrator.undo({ matchId: binding.matchId, steps: Number(arg) || 1 });
        if (!res.ok) return { kind: 'error', text: res.error };
        return { kind: 'success', text: `已悔棋 ${res.undone} 步（剩余 ${res.remainingUndo} 次）。` };
      }

      if (sub === 'resign') {
        const res = orchestrator.resign({ matchId: binding.matchId, reason: '命令认输' });
        if (!res.ok) return { kind: 'error', text: res.error };
        return { kind: 'success', text: `本局结束：${res.match.game.result}` };
      }

      if (sub === 'export') {
        return { kind: 'success', text: '```text\n' + exportPGN(binding.match.game, binding.match.title) + '\n```' };
      }

      return { kind: 'error', text: `未知子命令：${sub}。输入 /xiangqi help 查看用法。` };
    },
  });

  return typeof dispose === 'function' ? dispose : () => {};
}
