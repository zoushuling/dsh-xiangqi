/**
 * dsh-xiangqi 宿主插件入口。
 *
 * 特点：
 *  - 内置 ./lib/engine.js 纯规则内核，完全移除本地象棋搜索引擎。
 *  - 工具按会话条件注册，避免污染普通编码会话。
 *  - 集成 GitHub 开源人设插件 dsh-soul-md，支持卡片导入与会话级人设切换。
 *  - 提供右侧栏会话棋盘与左侧栏独立象棋大厅的后端路由、SSE 推送及双会话机机编排器。
 */

import { MatchStore, resolveDataDir } from './lib/store.js';
import { PersonaBridge } from './lib/persona-bridge.js';
import { XiangqiOrchestrator } from './lib/orchestrator.js';
import { registerTools } from './lib/tools.js';
import { registerCommands } from './lib/commands.js';
import { registerFetchRoutes, registerRoutes } from './lib/routes.js';
import { SIDE_CN } from './lib/rules.js';

export const name = 'dsh-xiangqi';
export const inject = ['tools', 'commands', 'systemPrompt'];

function makeServiceReader(ctx) {
  return (serviceName) => {
    try {
      const reflect = ctx?.reflect;
      if (reflect && typeof reflect.get === 'function') {
        const strict = reflect.get(serviceName);
        if (strict) return strict;
        return reflect.get(serviceName, false) || null;
      }
      return ctx?.[serviceName] || null;
    } catch {
      return null;
    }
  };
}

export function apply(ctx, config = {}) {
  const getService = makeServiceReader(ctx);
  const store = new MatchStore(config?.dataDir || resolveDataDir());
  const personaBridge = new PersonaBridge({
    getSettings: () => getService('settings'),
    store,
  });
  const orchestrator = new XiangqiOrchestrator({
    store,
    personaBridge,
    getService,
    logger: ctx?.logger,
  });

  const mount = () => {
    const disposers = [];

    disposers.push(registerTools(ctx, { store, orchestrator, getService }));
    disposers.push(registerCommands(ctx, { store, orchestrator }));
    if (typeof ctx?.inject === 'function') {
      const fork = ctx.inject(['connection'], (connCtx) => {
        if (typeof connCtx?.effect === 'function') {
          connCtx.effect(
            () => registerFetchRoutes(connCtx, { store, personaBridge, orchestrator, logger: connCtx?.logger || ctx?.logger }),
            'dsh-xiangqi: connection fetch routes',
          );
        } else {
          registerFetchRoutes(connCtx, { store, personaBridge, orchestrator, logger: connCtx?.logger || ctx?.logger });
        }
      });
      if (fork && typeof fork.dispose === 'function') {
        disposers.push(() => fork.dispose());
      } else if (typeof fork === 'function') {
        disposers.push(fork);
      }
    } else {
      disposers.push(
        registerRoutes(ctx, { store, personaBridge, orchestrator, logger: ctx?.logger }),
      );
    }

    // 动态 runtime 上下文：仅对已绑定象棋对局的会话提供一行状态锚点（普通会话返回空串，保护 KV cache）
    if (ctx?.systemPrompt && typeof ctx.systemPrompt.context === 'function') {
      let order = 240;
      try {
        if (typeof ctx.systemPrompt.getContextOrder === 'function') {
          order = ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 2;
        }
      } catch {
        /* fallback order */
      }
      disposers.push(
        ctx.systemPrompt.context({
          name: 'dsh-xiangqi:state',
          order,
          text: (assembly) => {
            const sid = assembly?.agent?.session?.id;
            if (!sid) return '';
            const binding = store.getBinding(sid);
            const fallbackPersona = personaBridge.fallbackPromptText(sid);
            if (!binding && !fallbackPersona) return '';
            const parts = [];
            if (fallbackPersona) parts.push(fallbackPersona);
            if (binding) {
              const g = binding.match.game;
              const seatCn = binding.seat === 'red' ? '红方' : '黑方';
              const last = g.history.length ? g.history[g.history.length - 1] : null;
              parts.push(
                `[象棋状态] 对局=${binding.matchId} | 模式=${binding.match.mode} | 你执=${seatCn} | 当前轮次=${SIDE_CN[g.turn]} | 手数=${g.history.length}` +
                  (last ? ` | 上手=${last.side}${last.notation}(${last.coord})` : '') +
                  (g.over ? ` | 终局=${g.result}` : ''),
              );
            }
            return parts.join('\n\n');
          },
        }),
      );
    }

    return () => {
      orchestrator.dispose();
      for (const d of disposers.splice(0)) {
        try {
          if (typeof d === 'function') d();
        } catch {
          /* ignore */
        }
      }
    };
  };

  if (typeof ctx?.effect === 'function') {
    ctx.effect(mount, 'dsh-xiangqi: host');
  } else {
    mount();
  }
}
