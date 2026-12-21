/**
 * 开源人设插件适配桥（优先适配 GitHub 开源插件 dsh-soul-md）。
 *
 * 职责：
 *  1. 从包内 ./personas.js 读取 7 套内置象棋人设定义（独立自包含，无跨仓依赖），
 *     转换为适用于 DSH 纯模型对弈的 Markdown 人设卡（不含本地引擎及旧 JSON 输出格式）。
 *  2. 探测宿主中已安装的 dsh-soul-md（settings namespace: `soul-md`），
 *     实现幂等导入 7 套象棋人设卡、列举用户与开源插件中的所有卡片、以及按会话绑定卡片。
 *  3. 若 dsh-soul-md 未启用/不可写时，优雅降级为插件自带系统提示注入与内存/落盘映射。
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const PERSONAS_PATH = path.resolve(__dirname, './personas.js');

require(PERSONAS_PATH);
const OrigPersonas = globalThis.Personas;

const SOUL_MD_NS = 'soul-md';

/** 将原版网页人设对象转为面向纯模型 DSH 对弈的 Markdown 卡片正文。 */
export function formatXiangqiPersonaMarkdown(p) {
  const styleLabel = OrigPersonas?.STYLE_LABEL?.[p.style] || '均衡';
  const styleHint = OrigPersonas?.STYLE_HINT?.[p.style] || '攻守平衡，追求合理走法。';
  return [
    `# ${p.emoji || '♟️'} ${p.name}`,
    '',
    '## 性格与说话风格',
    p.desc || '',
    '',
    '## 象棋棋风（纯模型自主推演）',
    `- 棋风定位：${styleLabel} —— ${styleHint}`,
    `- 嘲讽倾向：${p.taunt ?? 5}/10`,
    `- 话痨程度：${p.talkative ?? 5}/10`,
    p.extra ? `- 表达要求：${p.extra}` : '',
    p.systemPrompt ? `- 专属补充：${p.systemPrompt}` : '',
    '',
    '## DSH 对弈约定',
    '- 完全依靠自己的棋理推演与空间计算来选招（没有本地引擎评分）。',
    '- 每次轮到自己走子，如需要确认可走着法请调用 `xiangqi_legal_moves`，最终必须调用 `xiangqi_move` 落子。',
    '- 发言口语化、贴合人设，不要在聊天里抄写整张棋盘。',
  ].filter(Boolean).join('\n');
}

export function getBuiltinXiangqiPersonas() {
  const presets = OrigPersonas?.PRESETS || [];
  return presets.map((p) => ({
    id: p.id,
    cardName: `${p.emoji ? p.emoji + ' ' : ''}${p.name}`.trim(),
    name: p.name,
    emoji: p.emoji || '♟️',
    style: p.style,
    styleLabel: OrigPersonas?.STYLE_LABEL?.[p.style] || '均衡',
    taunt: p.taunt,
    talkative: p.talkative,
    desc: p.desc,
    markdown: formatXiangqiPersonaMarkdown(p),
    source: 'xiangqi-preset',
  }));
}

export class PersonaBridge {
  /**
   * @param {object} options
   * @param {() => object|null} options.getSettings - 读取宿主 ctx.settings 服务
   * @param {object} options.store - MatchStore 实例（保存降级映射）
   */
  constructor({ getSettings, store }) {
    this.getSettings = getSettings;
    this.store = store;
    this.builtins = getBuiltinXiangqiPersonas();
  }

  /** 读取 soul-md 当前 settings descriptor（若插件未启用则返回 null）。 */
  _readSoulDescriptor() {
    const settings = this.getSettings?.();
    if (!settings || typeof settings.describe !== 'function') return null;
    try {
      const list = settings.describe();
      return Array.isArray(list) ? list.find((d) => d.ns === SOUL_MD_NS) || null : null;
    } catch {
      return null;
    }
  }

  detectProvider() {
    const desc = this._readSoulDescriptor();
    if (!desc) {
      return {
        provider: 'builtin-fallback',
        available: false,
        name: '内置象棋人设（未检测到 dsh-soul-md）',
        cardCount: this.builtins.length,
      };
    }
    const cards = desc.value?.cards || {};
    return {
      provider: 'dsh-soul-md',
      available: true,
      name: 'dsh-soul-md（开源人设卡插件）',
      activeCard: desc.value?.active || '',
      cardCount: Object.keys(cards).length,
      revision: desc.revision,
    };
  }

  /** 列出所有人设（优先合并 dsh-soul-md 中的人设卡 + 象棋预设卡）。 */
  listPersonas() {
    const builtinsByCardName = new Map(this.builtins.map((b) => [b.cardName, b]));
    const builtinsById = new Map(this.builtins.map((b) => [b.id, b]));
    const desc = this._readSoulDescriptor();
    const out = [];
    const seen = new Set();

    if (desc?.value?.cards && typeof desc.value.cards === 'object') {
      for (const [cardName, markdown] of Object.entries(desc.value.cards)) {
        const builtin = builtinsByCardName.get(cardName);
        seen.add(cardName);
        out.push({
          id: builtin ? builtin.id : `soul:${cardName}`,
          cardName,
          name: builtin ? builtin.name : cardName,
          emoji: builtin ? builtin.emoji : '🎭',
          styleLabel: builtin ? builtin.styleLabel : '自定义卡',
          taunt: builtin?.taunt ?? null,
          talkative: builtin?.talkative ?? null,
          desc: builtin ? builtin.desc : String(markdown || '').slice(0, 140),
          markdown: String(markdown || ''),
          inSoulMd: true,
          isXiangqiPreset: !!builtin,
          isDefaultActive: desc.value?.active === cardName,
          cover: desc.value?.cardCovers?.[cardName] || '',
        });
      }
    }

    for (const b of this.builtins) {
      if (seen.has(b.cardName)) continue;
      out.push({
        ...b,
        inSoulMd: false,
        isXiangqiPreset: true,
        isDefaultActive: false,
        cover: '',
      });
    }

    return {
      provider: this.detectProvider(),
      personas: out,
      byId: builtinsById,
    };
  }

  /** 按 id 或 cardName 查找人设。 */
  resolvePersona(idOrName) {
    if (!idOrName) return null;
    const { personas } = this.listPersonas();
    return (
      personas.find((p) => p.id === idOrName || p.cardName === idOrName || p.name === idOrName) ||
      null
    );
  }

  async _withRetry(fn, maxAttempts = 3) {
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const msg = String(err?.code || err?.message || err || '');
        if (!/SETTINGS_CONFLICT/i.test(msg) || attempt >= maxAttempts) {
          throw err;
        }
      }
    }
    throw lastErr;
  }

  /**
   * 幂等将 7 套象棋人设导入到 dsh-soul-md 卡片库中。
   * 已存在的同名卡片保留用户修改，不强行覆盖（除非 overwrite=true）。
   */
  async seedXiangqiPersonas({ overwrite = false } = {}) {
    const settings = this.getSettings?.();
    if (!settings || !this._readSoulDescriptor()) {
      return {
        ok: false,
        provider: 'builtin-fallback',
        added: [],
        existing: this.builtins.map((b) => b.cardName),
        message: '未检测到 dsh-soul-md 插件，将继续使用内置象棋人设。',
      };
    }

    return this._withRetry(async () => {
      const desc = this._readSoulDescriptor();
      if (!desc) {
        return {
          ok: false,
          provider: 'builtin-fallback',
          added: [],
          existing: this.builtins.map((b) => b.cardName),
          message: '未检测到 dsh-soul-md 插件，将继续使用内置象棋人设。',
        };
      }

      const current = desc.value || {};
      const nextCards = { ...(current.cards || {}) };
      const nextDisabled = new Set(Array.isArray(current.memory?.disabledCards) ? current.memory.disabledCards : []);
      const added = [];
      const existing = [];

      for (const b of this.builtins) {
        if (Object.hasOwn(nextCards, b.cardName) && !overwrite) {
          existing.push(b.cardName);
        } else {
          nextCards[b.cardName] = b.markdown;
          added.push(b.cardName);
        }
        // 象棋对局人设默认无需把每步下棋写进全局长期记忆，避免跨局污染
        nextDisabled.add(b.cardName);
      }

      await settings.update(
        SOUL_MD_NS,
        {
          ...current,
          cards: nextCards,
          memory: {
            ...(current.memory || {}),
            disabledCards: [...nextDisabled],
          },
        },
        desc.revision,
      );

      return {
        ok: true,
        provider: 'dsh-soul-md',
        added,
        existing,
        total: Object.keys(nextCards).length,
      };
    });
  }

  /**
   * 为指定会话绑定人设卡。
   * 如果 dsh-soul-md 已启用且目标卡片尚不在 soul-md 中，先自动补写入该卡片再绑定 sessionId。
   */
  async bindSessionPersona(sessionId, idOrName) {
    if (!sessionId) return { ok: false, error: '缺少 sessionId' };
    const resolved = this.resolvePersona(idOrName) || this.builtins[0];
    if (!resolved) return { ok: false, error: '未找到指定人设' };

    this.store?.setSessionPersona(sessionId, resolved.cardName);

    const settings = this.getSettings?.();
    if (!settings || !this._readSoulDescriptor()) {
      return {
        ok: true,
        provider: 'builtin-fallback',
        persona: resolved,
      };
    }

    return this._withRetry(async () => {
      const desc = this._readSoulDescriptor();
      if (!desc) {
        return {
          ok: true,
          provider: 'builtin-fallback',
          persona: resolved,
        };
      }

      const current = desc.value || {};
      const nextCards = { ...(current.cards || {}) };
      const nextSessions = { ...(current.sessions || {}) };
      if (!Object.hasOwn(nextCards, resolved.cardName)) {
        nextCards[resolved.cardName] = resolved.markdown;
      }
      nextSessions[sessionId] = resolved.cardName;

      await settings.update(
        SOUL_MD_NS,
        {
          ...current,
          cards: nextCards,
          sessions: nextSessions,
        },
        desc.revision,
      );

      return {
        ok: true,
        provider: 'dsh-soul-md',
        persona: resolved,
      };
    });
  }

  /**
   * 仅当外部 dsh-soul-md 未生效时，通过本插件的 systemPrompt.context 提供人设回退。
   */
  fallbackPromptText(sessionId) {
    if (!sessionId) return '';
    const desc = this._readSoulDescriptor();
    const chosen = this.store?.getSessionPersona(sessionId);
    if (!chosen) return '';
    // 如果 dsh-soul-md 已经自己接管了该 sessionId 且卡片存在，不重复注入
    if (desc?.value?.sessions?.[sessionId] && desc?.value?.cards?.[desc.value.sessions[sessionId]]) {
      return '';
    }
    const p = this.resolvePersona(chosen);
    return p ? p.markdown : '';
  }
}
