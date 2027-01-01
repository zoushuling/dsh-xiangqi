/**
 * dsh-xiangqi 客户端插件（无构建 React，复用宿主主题 --dsw-alias-*）。
 *
 * 提供两个互补入口：
 *  1. 会话绑定右侧栏标签页（sidebarRightTabs + sidebar.right.pane.tab）：
 *     边聊天边用 SVG 棋盘点选走子、翻转、悔棋、认输、导出棋谱，SSE 实时同步。
 *  2. 左侧栏独立大厅（sidebar.panellist + main）：
 *     - 对局与观战台（实时 SVG 棋盘 + 双方对话流 + 走法记录 + 跳转红/黑会话）
 *     - 机机对战编排器（自选已有会话或自动新建专用 xiangqi 会话，选 dsh-soul-md 人设）
 *     - 人设卡集成面板（查看 dsh-soul-md 状态、一键导入 7 套象棋人设卡、快速开局）
 */

window.__ModuleLoader__.load({
  id: '@zoushuling/dsh-xiangqi',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const module = { exports: {} };
    const exports = module.exports;

    const PLUGIN_ID = 'dsh-xiangqi';
    const TAB_KIND = 'xiangqi';
    const PANEL_ORDER = 65;
    // 文档相对路径：同时兼容 DSH Web 根路径、子路径反向代理与 DSH Desktop Electron (__DSH_TRANSPORT__.fetch)
    const API = 'api/dsh-xiangqi';

    function transportFetch(input, init) {
      const carrier = globalThis.__DSH_TRANSPORT__ && typeof globalThis.__DSH_TRANSPORT__.fetch === 'function'
        ? globalThis.__DSH_TRANSPORT__.fetch
        : null;
      return carrier ? carrier(input, init) : globalThis.fetch(input, init);
    }

    // ── HTTP & SSE 工具 ──────────────────────────────────────────────────
    async function apiGet(path) {
      const res = await transportFetch(API + path, { method: 'GET', headers: { accept: 'application/json' } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    async function apiPost(path, body) {
      const res = await transportFetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body || {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    // ── 样式（严格遵循宿主 --dsw-alias-* 主题令牌）─────────────────────
    const CSS = `
.xq-root{
  --xq-bg:var(--dsw-alias-bg-layer-1,Canvas);
  --xq-surface:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));
  --xq-card:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.09));
  --xq-text:var(--dsw-alias-label-primary,CanvasText);
  --xq-sub:var(--dsw-alias-label-secondary,rgba(127,127,127,.82));
  --xq-dim:var(--dsw-alias-label-tertiary,rgba(127,127,127,.64));
  --xq-border:var(--dsw-alias-border-l2,rgba(127,127,127,.24));
  --xq-accent:var(--dsw-alias-brand-primary,#3b82f6);
  --xq-danger:var(--dsw-alias-state-error-primary,#d94848);
  --xq-ok:var(--dsw-alias-state-success-primary,#1f9d63);
  --xq-warn:#d97706;
  color:var(--xq-text);
  font-size:13px;
  line-height:1.5;
  box-sizing:border-box;
}
.xq-root *,.xq-root *::before,.xq-root *::after{box-sizing:border-box;}
.xq-lobby{height:100%;overflow:auto;padding:20px 24px 36px;padding-block-start:calc(20px + var(--dsh-frame-top-clearance,0px));}
.xq-side{height:100%;overflow:auto;padding:12px 14px 20px;display:flex;flex-direction:column;gap:10px;}
.xq-card{background:var(--xq-surface);border:1px solid var(--xq-border);border-radius:12px;padding:12px 14px;}
.xq-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.xq-between{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
.xq-btn{
  cursor:pointer;border:1px solid var(--xq-border);background:var(--xq-card);color:var(--xq-text);
  border-radius:8px;padding:5px 11px;font-size:12px;font-weight:500;transition:opacity .15s,border-color .15s;
}
.xq-btn:hover:not(:disabled){border-color:var(--xq-accent);}
.xq-btn:disabled{opacity:.48;cursor:not-allowed;}
.xq-btn.is-primary{background:var(--xq-accent);color:#fff;border-color:transparent;}
.xq-btn.is-danger{color:var(--xq-danger);border-color:color-mix(in srgb,var(--xq-danger) 45%,transparent);}
.xq-tabs{display:inline-flex;gap:4px;padding:3px;border-radius:10px;background:var(--xq-surface);border:1px solid var(--xq-border);}
.xq-tab{border:0;background:transparent;color:var(--xq-sub);padding:5px 12px;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;}
.xq-tab.is-active{background:var(--xq-card);color:var(--xq-text);box-shadow:0 1px 2px rgba(0,0,0,.08);}
.xq-select,.xq-input{
  width:100%;padding:6px 10px;border-radius:8px;border:1px solid var(--xq-border);
  background:var(--xq-card);color:var(--xq-text);font-size:12px;
}
.xq-badge{
  display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;
  font-size:11px;font-weight:600;border:1px solid var(--xq-border);background:var(--xq-card);
}
.xq-badge.red{color:#c93b2b;border-color:rgba(201,59,43,.35);background:rgba(201,59,43,.09);}
.xq-badge.black{color:var(--xq-text);border-color:var(--xq-border);}
.xq-badge.ok{color:var(--xq-ok);border-color:color-mix(in srgb,var(--xq-ok) 40%,transparent);}
.xq-badge.warn{color:var(--xq-warn);border-color:rgba(217,119,6,.4);}
.xq-lobby-grid{display:grid;grid-template-columns:250px minmax(300px,460px) minmax(240px,1fr);gap:14px;align-items:start;margin-top:14px;}
@media (max-width:1100px){.xq-lobby-grid{grid-template-columns:1fr;}}
.xq-list-item{
  width:100%;text-align:left;padding:9px 10px;border-radius:9px;border:1px solid var(--xq-border);
  background:var(--xq-card);color:var(--xq-text);margin-bottom:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;
}
.xq-list-item.is-selected{border-color:var(--xq-accent);box-shadow:0 0 0 1px var(--xq-accent);}
.xq-list-main{flex:1;min-width:0;border:0;background:transparent;color:inherit;text-align:left;padding:0;cursor:pointer;}
.xq-btn-xs{padding:2px 7px;font-size:11px;border-radius:6px;}
.xq-history{max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:4px;font-size:12px;}
.xq-move-pill{display:flex;justify-content:space-between;padding:4px 8px;border-radius:6px;background:var(--xq-card);}
.xq-chatter{max-height:300px;overflow:auto;display:flex;flex-direction:column;gap:10px;padding-right:2px;}
.xq-chat-msg{
  padding:9px 11px;border-radius:9px;border:1px solid var(--xq-border);
  border-left:3.5px solid #64748b;background:var(--xq-card);font-size:12px;
  box-shadow:0 1px 2px rgba(0,0,0,.04);
}
.xq-chat-msg.is-red{border-left-color:#c93b2b;}
.xq-chat-msg.is-black{border-left-color:#334155;}
.xq-persona-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;margin-top:12px;}
.xq-board-wrap{width:100%;max-width:440px;margin:0 auto;user-select:none;}
.xq-side .xq-board-wrap{max-width:360px;}
.xq-err{color:var(--xq-danger);font-size:12px;}
.xq-dim{color:var(--xq-dim);font-size:12px;}
`;

    function useStyleOnce() {
      React.useEffect(() => {
        if (document.getElementById('dsh-xiangqi-styles')) return;
        const el = document.createElement('style');
        el.id = 'dsh-xiangqi-styles';
        el.textContent = CSS;
        document.head.appendChild(el);
      }, []);
    }

    // ── 单例共享 SSE 事件订阅管理器（兼容 Web EventSource 与 Desktop __DSH_TRANSPORT__.fetch）──
    const sharedEvents = {
      listeners: new Set(),
      es: null,
      abortCtrl: null,
      pollTimer: null,
      reconnectTimer: null,
      backoffMs: 1000,
      scheduleReconnect() {
        if (this.listeners.size === 0 || this.reconnectTimer) return;
        const wait = this.backoffMs;
        this.backoffMs = Math.min(5000, this.backoffMs * 2);
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, wait);
      },
      async connectViaTransport(carrier) {
        const ctrl = new AbortController();
        this.abortCtrl = ctrl;
        try {
          const res = await carrier(`${API}/events`, {
            method: 'GET',
            headers: { accept: 'text/event-stream' },
            signal: ctrl.signal,
          });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          this.backoffMs = 1000;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done || ctrl.signal.aborted) break;
            buf += decoder.decode(value, { stream: true });
            const blocks = buf.split(/\r?\n\r?\n/);
            buf = blocks.pop() || '';
            for (const block of blocks) {
              if (!block.trim()) continue;
              let eventName = 'message';
              const dataLines = [];
              for (const line of block.split(/\r?\n/)) {
                if (line.startsWith(':')) continue;
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
              }
              if (eventName === 'match-updated') {
                let payload = {};
                try {
                  const raw = dataLines.join('\n');
                  if (raw) payload = JSON.parse(raw);
                } catch {
                  /* ignore */
                }
                this.emit(payload);
              }
            }
          }
        } catch {
          /* reconnect below unless aborted */
        } finally {
          if (this.abortCtrl === ctrl) this.abortCtrl = null;
          if (!ctrl.signal.aborted) this.scheduleReconnect();
        }
      },
      connect() {
        if (this.es || this.abortCtrl || this.listeners.size === 0) return;
        const carrier = globalThis.__DSH_TRANSPORT__ && typeof globalThis.__DSH_TRANSPORT__.fetch === 'function'
          ? globalThis.__DSH_TRANSPORT__.fetch
          : null;
        if (carrier) {
          void this.connectViaTransport(carrier);
          return;
        }
        try {
          const es = new EventSource(`${API}/events`);
          this.es = es;
          es.onopen = () => {
            this.backoffMs = 1000;
          };
          es.addEventListener('match-updated', (ev) => {
            let payload = {};
            try {
              if (ev && ev.data) payload = JSON.parse(ev.data);
            } catch {
              /* ignore */
            }
            this.emit(payload);
          });
          es.onerror = () => {
            if (this.es) {
              try {
                this.es.close();
              } catch {
                /* ignore */
              }
              this.es = null;
            }
            this.scheduleReconnect();
          };
        } catch {
          /* ignore */
        }
      },
      disconnect() {
        if (this.pollTimer) {
          clearInterval(this.pollTimer);
          this.pollTimer = null;
        }
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.abortCtrl) {
          try {
            this.abortCtrl.abort();
          } catch {
            /* ignore */
          }
          this.abortCtrl = null;
        }
        if (this.es) {
          try {
            this.es.close();
          } catch {
            /* ignore */
          }
          this.es = null;
        }
      },
      emit(payload) {
        for (const fn of [...this.listeners]) {
          try {
            fn(payload);
          } catch {
            /* ignore */
          }
        }
      },
      subscribe(fn) {
        this.listeners.add(fn);
        this.connect();
        if (!this.pollTimer) {
          this.pollTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            this.emit({ reason: 'poll' });
          }, 30000);
        }
        return () => {
          this.listeners.delete(fn);
          if (this.listeners.size === 0) {
            this.disconnect();
          }
        };
      },
    };

    function useXiangqiEvents(onChange) {
      const cbRef = React.useRef(onChange);
      cbRef.current = onChange;
      React.useEffect(() => sharedEvents.subscribe((payload) => {
        cbRef.current && cbRef.current(payload);
      }), []);
    }

    // ── 交互式 SVG 棋盘组件 ──────────────────────────────────────────────
    const FILES = 'abcdefghi';
    const sqCoord = (r, c) => FILES[c] + String(r);

    function XiangqiBoard({ boardState, flipped, interactive, selectedFrom, onSelectFrom, onMoveCoord }) {
      if (!boardState || !boardState.board) {
        return h('div', { className: 'xq-card xq-dim', style: { textAlign: 'center', padding: 24 } }, '暂无棋盘数据');
      }

      const PAD_X = 36;
      const PAD_Y = 36;
      const CELL = 52;
      const W = PAD_X * 2 + CELL * 8; // 488
      const H = PAD_Y * 2 + CELL * 9; // 540

      const toScreenX = (c) => PAD_X + (flipped ? 8 - c : c) * CELL;
      const toScreenY = (r) => PAD_Y + (flipped ? 9 - r : r) * CELL;

      const legalTargets = new Map();
      if (selectedFrom && boardState.legalByFrom?.[selectedFrom]) {
        for (const t of boardState.legalByFrom[selectedFrom]) {
          legalTargets.set(t.to, t);
        }
      }

      // 棋盘底线与楚河汉界
      const lines = [];
      for (let r = 0; r < 10; r++) {
        lines.push(
          h('line', {
            key: `hr-${r}`,
            x1: PAD_X,
            y1: PAD_Y + r * CELL,
            x2: PAD_X + 8 * CELL,
            y2: PAD_Y + r * CELL,
            stroke: '#7c4e24',
            strokeWidth: r === 0 || r === 9 ? 2 : 1.15,
          }),
        );
      }
      for (let c = 0; c < 9; c++) {
        const x = PAD_X + c * CELL;
        if (c === 0 || c === 8) {
          lines.push(
            h('line', {
              key: `vc-${c}`,
              x1: x,
              y1: PAD_Y,
              x2: x,
              y2: PAD_Y + 9 * CELL,
              stroke: '#7c4e24',
              strokeWidth: 2,
            }),
          );
        } else {
          lines.push(
            h('line', {
              key: `vt-${c}`,
              x1: x,
              y1: PAD_Y,
              x2: x,
              y2: PAD_Y + 4 * CELL,
              stroke: '#7c4e24',
              strokeWidth: 1.15,
            }),
            h('line', {
              key: `vb-${c}`,
              x1: x,
              y1: PAD_Y + 5 * CELL,
              x2: x,
              y2: PAD_Y + 9 * CELL,
              stroke: '#7c4e24',
              strokeWidth: 1.15,
            }),
          );
        }
      }
      // 九宫斜线（不受翻转影响，对称位置）
      lines.push(
        h('line', { key: 'p1', x1: PAD_X + 3 * CELL, y1: PAD_Y, x2: PAD_X + 5 * CELL, y2: PAD_Y + 2 * CELL, stroke: '#7c4e24', strokeWidth: 1.15 }),
        h('line', { key: 'p2', x1: PAD_X + 5 * CELL, y1: PAD_Y, x2: PAD_X + 3 * CELL, y2: PAD_Y + 2 * CELL, stroke: '#7c4e24', strokeWidth: 1.15 }),
        h('line', { key: 'p3', x1: PAD_X + 3 * CELL, y1: PAD_Y + 7 * CELL, x2: PAD_X + 5 * CELL, y2: PAD_Y + 9 * CELL, stroke: '#7c4e24', strokeWidth: 1.15 }),
        h('line', { key: 'p4', x1: PAD_X + 5 * CELL, y1: PAD_Y + 7 * CELL, x2: PAD_X + 3 * CELL, y2: PAD_Y + 9 * CELL, stroke: '#7c4e24', strokeWidth: 1.15 }),
      );

      // 坐标刻度
      const labels = [];
      for (let c = 0; c < 9; c++) {
        const fileChar = FILES[flipped ? 8 - c : c];
        labels.push(
          h('text', {
            key: `fc-${c}`,
            x: PAD_X + c * CELL,
            y: PAD_Y + 9 * CELL + 24,
            textAnchor: 'middle',
            fontSize: 11,
            fill: '#7c4e24',
            opacity: 0.78,
          }, fileChar),
        );
      }
      for (let r = 0; r < 10; r++) {
        const rowNum = flipped ? 9 - r : r;
        labels.push(
          h('text', {
            key: `rn-${r}`,
            x: 14,
            y: PAD_Y + r * CELL + 4,
            textAnchor: 'middle',
            fontSize: 11,
            fill: '#7c4e24',
            opacity: 0.78,
          }, String(rowNum)),
        );
      }

      // 格子交互点 & 棋子
      const pieces = [];
      const markers = [];
      const lastFrom = boardState.lastMove?.from;
      const lastTo = boardState.lastMove?.to;

      for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 9; c++) {
          const coord = sqCoord(r, c);
          const cx = toScreenX(c);
          const cy = toScreenY(r);
          const piece = boardState.board[r][c];
          const isSelected = selectedFrom === coord;
          const targetInfo = legalTargets.get(coord);
          const isLast = coord === lastFrom || coord === lastTo;
          const isKingCheck = boardState.kingInCheck === coord;

          if (isLast) {
            markers.push(
              h('rect', {
                key: `last-${coord}`,
                x: cx - 22,
                y: cy - 22,
                width: 44,
                height: 44,
                rx: 8,
                fill: 'rgba(59,130,246,.14)',
                stroke: '#2563eb',
                strokeWidth: 1.6,
                strokeDasharray: '4 2',
              }),
            );
          }

          if (isKingCheck) {
            markers.push(
              h('circle', {
                key: `chk-${coord}`,
                cx,
                cy,
                r: 24,
                fill: 'rgba(220,38,38,.22)',
                stroke: '#dc2626',
                strokeWidth: 2.2,
              }),
            );
          }

          const handleCellClick = () => {
            if (!interactive || boardState.over) return;
            if (targetInfo) {
              onMoveCoord && onMoveCoord(targetInfo.coord);
              return;
            }
            if (piece && piece.color === boardState.turn) {
              onSelectFrom && onSelectFrom(isSelected ? null : coord);
            } else {
              onSelectFrom && onSelectFrom(null);
            }
          };

          if (piece) {
            const isRed = piece.color === 'r';
            pieces.push(
              h(
                'g',
                {
                  key: `p-${coord}`,
                  onClick: handleCellClick,
                  style: { cursor: interactive && (piece.color === boardState.turn || !!targetInfo) ? 'pointer' : 'default' },
                },
                h('circle', {
                  cx,
                  cy: cy + 2,
                  r: 21,
                  fill: 'rgba(40,20,5,.25)',
                }),
                h('circle', {
                  cx,
                  cy,
                  r: 21,
                  fill: isRed ? '#fff7eb' : '#fcf6ea',
                  stroke: isSelected ? '#2563eb' : targetInfo ? '#dc2626' : isRed ? '#b92b27' : '#2d2a26',
                  strokeWidth: isSelected || targetInfo ? 3 : 2,
                }),
                h('circle', {
                  cx,
                  cy,
                  r: 17.5,
                  fill: 'none',
                  stroke: isRed ? 'rgba(185,43,39,.45)' : 'rgba(45,42,38,.35)',
                  strokeWidth: 1,
                }),
                h(
                  'text',
                  {
                    x: cx,
                    y: cy + 7.5,
                    textAnchor: 'middle',
                    fontFamily: "'STKaiti','KaiTi','SimSun',serif",
                    fontSize: 22,
                    fontWeight: 700,
                    fill: isRed ? '#b92b27' : '#1f1d1a',
                  },
                  piece.label,
                ),
              ),
            );
          } else if (targetInfo) {
            markers.push(
              h(
                'g',
                { key: `dot-${coord}`, onClick: handleCellClick, style: { cursor: 'pointer' } },
                h('circle', { cx, cy, r: 19, fill: 'transparent' }),
                h('circle', { cx, cy, r: 7.5, fill: 'rgba(16,185,129,.88)', stroke: '#fff', strokeWidth: 1.5 }),
              ),
            );
          } else {
            pieces.push(
              h('circle', {
                key: `hit-${coord}`,
                cx,
                cy,
                r: 18,
                fill: 'transparent',
                onClick: handleCellClick,
              }),
            );
          }
        }
      }

      return h(
        'div',
        { className: 'xq-board-wrap' },
        h(
          'svg',
          {
            viewBox: `0 0 ${W} ${H}`,
            style: {
              width: '100%',
              height: 'auto',
              display: 'block',
              borderRadius: 12,
              background: 'linear-gradient(160deg,#f4dcb4 0%,#e5be84 100%)',
              border: '2px solid #8a5627',
              boxShadow: '0 6px 20px rgba(0,0,0,.14)',
            },
          },
          h('rect', { x: 18, y: 18, width: W - 36, height: H - 36, rx: 6, fill: 'none', stroke: '#8a5627', strokeWidth: 1.3, opacity: 0.6 }),
          ...lines,
          h(
            'text',
            {
              x: PAD_X + 2 * CELL,
              y: PAD_Y + 4.5 * CELL + 7,
              textAnchor: 'middle',
              fontFamily: "'STKaiti','KaiTi','SimSun',serif",
              fontSize: 20,
              fill: '#7c4e24',
              opacity: 0.72,
            },
            flipped ? '漢 界' : '楚 河',
          ),
          h(
            'text',
            {
              x: PAD_X + 6 * CELL,
              y: PAD_Y + 4.5 * CELL + 7,
              textAnchor: 'middle',
              fontFamily: "'STKaiti','KaiTi','SimSun',serif",
              fontSize: 20,
              fill: '#7c4e24',
              opacity: 0.72,
            },
            flipped ? '楚 河' : '漢 界',
          ),
          ...labels,
          ...markers,
          ...pieces,
        ),
      );
    }

    // ── 模型与思考强度选择工具及组件（数据来自宿主 modelCatalog）──────────
    function parseModelKey(key) {
      if (!key || typeof key !== 'string') return null;
      const idx = key.indexOf('::');
      if (idx <= 0) return null;
      const provider = key.slice(0, idx);
      const model = key.slice(idx + 2);
      return provider && model ? { provider, model } : null;
    }

    function buildModelSelectionPayload(modelKey, effort, defaultModel) {
      const cleanEffort = typeof effort === 'string' ? effort.trim() : '';
      const parsed = parseModelKey(modelKey);
      if (parsed) {
        return {
          provider: parsed.provider,
          model: parsed.model,
          ...(cleanEffort ? { reasoningEffort: cleanEffort } : {}),
        };
      }
      if (cleanEffort && defaultModel?.provider && defaultModel?.model) {
        return {
          provider: String(defaultModel.provider),
          model: String(defaultModel.model),
          reasoningEffort: cleanEffort,
        };
      }
      return null;
    }

    function formatModelWithEffort(modelLabel, reasoningEffort, models) {
      if (!modelLabel) return '';
      if (!reasoningEffort) return modelLabel;
      let effortName = reasoningEffort;
      if (Array.isArray(models)) {
        const matchedModel = models.find((m) => m.model === modelLabel);
        const matchedEffort = matchedModel?.efforts?.find((ef) => ef.id === reasoningEffort);
        if (matchedEffort?.name) effortName = matchedEffort.name;
      }
      return `${modelLabel} · ${effortName}`;
    }

    function ModelEffortPicker({
      models,
      defaultModel,
      modelKey,
      effort,
      onModelChange,
      onEffortChange,
      defaultOptionLabel = '系统默认模型',
      modelLabelText = 'AI 模型',
      effortLabelText = '思考强度',
      compact = false,
      modelsAvailable = true,
      modelsError = '',
    }) {
      const safeModels = Array.isArray(models) ? models : [];
      const defaultOpt = defaultModel?.provider && defaultModel?.model
        ? safeModels.find((m) => m.provider === defaultModel.provider && m.model === defaultModel.model) || null
        : null;
      const effectiveOption = modelKey
        ? safeModels.find((m) => m.key === modelKey) || null
        : defaultOpt;

      const grouped = [];
      const groupMap = new Map();
      for (const m of safeModels) {
        let grp = groupMap.get(m.provider);
        if (!grp) {
          grp = { id: m.provider, name: m.providerName || m.provider, items: [] };
          groupMap.set(m.provider, grp);
          grouped.push(grp);
        }
        grp.items.push(m);
      }

      const efforts = Array.isArray(effectiveOption?.efforts) ? effectiveOption.efforts : [];
      const defaultEffortId = !modelKey && defaultModel?.reasoningEffort
        ? String(defaultModel.reasoningEffort)
        : effectiveOption?.defaultEffort || '';
      const findEffortName = (id) => {
        if (!id) return '';
        const found = efforts.find((ef) => ef.id === id);
        return found?.name || id;
      };
      const defaultEffortLabel = defaultEffortId
        ? `默认（${findEffortName(defaultEffortId)}）`
        : '默认（跟随供应商）';
      const activeEffortObj = effort
        ? efforts.find((ef) => ef.id === effort) || null
        : defaultEffortId
          ? efforts.find((ef) => ef.id === defaultEffortId) || null
          : null;

      const gap = compact ? 6 : 8;
      const labelStyle = { marginBottom: compact ? 2 : 4 };

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap } },
        h(
          'div',
          null,
          modelLabelText ? h('div', { className: 'xq-dim', style: labelStyle }, modelLabelText) : null,
          h(
            'select',
            {
              className: 'xq-select',
              value: modelKey || '',
              onChange: (e) => {
                onModelChange && onModelChange(e.target.value);
                onEffortChange && onEffortChange('');
              },
            },
            h('option', { value: '' }, defaultOpt ? `${defaultOptionLabel}（${defaultOpt.name}）` : defaultOptionLabel),
            ...grouped.map((grp) =>
              h(
                'optgroup',
                { key: grp.id, label: grp.name },
                ...grp.items.map((m) =>
                  h('option', { key: m.key, value: m.key }, m.name || m.model),
                ),
              ),
            ),
          ),
          modelsAvailable === false && safeModels.length === 0
            ? h(
                'div',
                { className: 'xq-dim', style: { marginTop: 3, fontSize: 11 } },
                modelsError
                  ? `模型目录加载失败：${modelsError}`
                  : '模型目录暂不可用，请点击「刷新」重试',
              )
            : null,
        ),
        efforts.length > 0
          ? h(
              'div',
              null,
              effortLabelText ? h('div', { className: 'xq-dim', style: labelStyle }, effortLabelText) : null,
              h(
                'select',
                {
                  className: 'xq-select',
                  value: effort || '',
                  onChange: (e) => onEffortChange && onEffortChange(e.target.value),
                },
                h('option', { value: '' }, defaultEffortLabel),
                ...efforts.map((ef) =>
                  h('option', { key: ef.id, value: ef.id }, ef.name || ef.id),
                ),
              ),
              activeEffortObj?.description
                ? h('div', { className: 'xq-dim', style: { marginTop: 3, fontSize: 11 } }, activeEffortObj.description)
                : null,
            )
          : effectiveOption
            ? h(
                'div',
                null,
                effortLabelText ? h('div', { className: 'xq-dim', style: labelStyle }, effortLabelText) : null,
                h(
                  'select',
                  { className: 'xq-select', value: '', disabled: true },
                  h('option', { value: '' }, '当前模型无可选思考强度'),
                ),
              )
            : null,
      );
    }

    // ── 右侧栏会话标签页组件 ─────────────────────────────────────────────
    function RightSidebarBody(props) {
      useStyleOnce();
      const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null;
      const sessionId = props.sessionId || props.boundSessionId || tabInfo?.tab?.sessionId || '';

      const [state, setState] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [busy, setBusy] = React.useState(false);
      const [err, setErr] = React.useState('');
      const [selectedFrom, setSelectedFrom] = React.useState(null);
      const [flipped, setFlipped] = React.useState(false);
      const [agentColor, setAgentColor] = React.useState('black');
      const [personaId, setPersonaId] = React.useState('');
      const [modelKey, setModelKey] = React.useState('');
      const [modelEffort, setModelEffort] = React.useState('');
      const [defaultModel, setDefaultModel] = React.useState(null);
      const [models, setModels] = React.useState([]);
      const [modelsAvailable, setModelsAvailable] = React.useState(true);
      const [modelsError, setModelsError] = React.useState('');
      const [showHistory, setShowHistory] = React.useState(false);
      const isVisible = tabInfo?.tab?.visible !== false;
      const eventTimerRef = React.useRef(null);

      const loadModels = React.useCallback(async () => {
        try {
          const mod = await apiGet('/models');
          setModels(mod.options || []);
          setDefaultModel(mod.default || null);
          setModelsAvailable(mod.available !== false);
          setModelsError(mod.error || '');
        } catch (e) {
          setModelsAvailable(false);
          setModelsError(e?.message || '请求失败');
        }
      }, []);

      React.useEffect(() => {
        loadModels();
      }, [loadModels]);

      const load = React.useCallback(async () => {
        try {
          const data = await apiGet(`/state?sessionId=${encodeURIComponent(sessionId)}`);
          setState(data);
          setErr('');
          if (data.personas?.length) {
            setPersonaId((cur) => cur || data.personas[0].id);
          }
        } catch (e) {
          setErr(e.message);
        } finally {
          setLoading(false);
        }
      }, [sessionId]);

      React.useEffect(() => {
        setSelectedFrom(null);
        load();
      }, [sessionId, load]);

      React.useEffect(() => {
        if (isVisible) {
          load();
          if (models.length === 0) loadModels();
        }
      }, [isVisible, load, loadModels, models.length]);

      React.useEffect(() => () => {
        if (eventTimerRef.current) clearTimeout(eventTimerRef.current);
      }, []);

      useXiangqiEvents(React.useCallback(() => {
        if (!isVisible) return;
        if (eventTimerRef.current) clearTimeout(eventTimerRef.current);
        eventTimerRef.current = setTimeout(() => {
          eventTimerRef.current = null;
          load();
        }, 150);
      }, [isVisible, load]));

      try {
      const match = state?.currentMatch || null;
      const binding = state?.binding || null;
      const personas = state?.personas || [];

      const agentSeatColor = binding?.agentSeat === 'red' ? 'r' : 'b';
      const humanSeatColor = agentSeatColor === 'r' ? 'b' : 'r';
      const isHumanTurn =
        match &&
        match.mode === 'human' &&
        !match.over &&
        match.status === 'playing' &&
        match.turn === humanSeatColor;

      const startNew = async () => {
        setBusy(true);
        setErr('');
        try {
          const r = await apiPost('/human/new', {
            sessionId,
            createNewSession: false,
            agentColor,
            personaId,
            modelSelection: buildModelSelectionPayload(modelKey, modelEffort, defaultModel),
            notifyAgent: true,
          });
          setFlipped(agentColor === 'red');
          setSelectedFrom(null);
          await load();
          return r;
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const sendMove = async (coord) => {
        if (!match) return;
        setBusy(true);
        setSelectedFrom(null);
        setErr('');
        try {
          await apiPost('/match/move', { matchId: match.id, move: coord });
          await load();
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const doUndo = async () => {
        if (!match) return;
        setBusy(true);
        setErr('');
        try {
          await apiPost('/match/undo', { matchId: match.id, steps: 1 });
          setSelectedFrom(null);
          await load();
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const doResign = async () => {
        if (!match) return;
        setBusy(true);
        setErr('');
        try {
          await apiPost('/match/resign', {
            matchId: match.id,
            winnerColor: binding?.agentSeat || 'black',
            reason: '玩家在棋盘认输',
          });
          await load();
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const copyPgn = async () => {
        if (!match?.pgn) return;
        try {
          await navigator.clipboard.writeText(match.pgn);
          setErr('已复制中文棋谱与 FEN 到剪贴板。');
        } catch {
          setErr('复制失败，请在象棋大厅查看导出文本。');
        }
      };

      if (loading && !state) {
        return h('div', { className: 'xq-root xq-side' }, h('div', { className: 'xq-dim' }, '正在加载中国象棋面板…'));
      }

      return h(
        'div',
        { className: 'xq-root xq-side' },
        h(
          'div',
          { className: 'xq-between' },
          h('strong', { style: { fontSize: 14 } }, '中国象棋'),
          h(
            'div',
            { className: 'xq-row' },
            h('button', { className: 'xq-btn', onClick: () => setFlipped((v) => !v) }, '翻转'),
            h('button', { className: 'xq-btn', onClick: () => { load(); loadModels(); }, disabled: busy }, '刷新'),
          ),
        ),
        err ? h('div', { className: 'xq-err' }, err) : null,
        !match
          ? h(
              'div',
              { className: 'xq-card' },
              h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '在当前会话开启人机对战'),
              h('div', { className: 'xq-dim', style: { marginBottom: 10 } }, '纯模型自主思考 + 宿主纯规则校验（零本地搜索引擎），人设由 dsh-soul-md 管理。'),
              h('div', { style: { marginBottom: 8 } },
                h('div', { className: 'xq-dim', style: { marginBottom: 4 } }, '我方执子'),
                h(
                  'select',
                  { className: 'xq-select', value: agentColor, onChange: (e) => setAgentColor(e.target.value) },
                  h('option', { value: 'black' }, '我执红先行（AI 执黑）'),
                  h('option', { value: 'red' }, '我执黑后手（AI 执红先走）'),
                ),
              ),
              h('div', { style: { marginBottom: 8 } },
                h('div', { className: 'xq-dim', style: { marginBottom: 4 } }, '对手人设卡'),
                h(
                  'select',
                  { className: 'xq-select', value: personaId, onChange: (e) => setPersonaId(e.target.value) },
                  ...personas.map((p) => h('option', { key: p.id, value: p.id }, `${p.cardName}${p.inSoulMd ? ' [soul-md]' : ''}`)),
                ),
              ),
              h('div', { style: { marginBottom: 10 } },
                h(ModelEffortPicker, {
                  models,
                  defaultModel,
                  modelKey,
                  effort: modelEffort,
                  onModelChange: setModelKey,
                  onEffortChange: setModelEffort,
                  defaultOptionLabel: '跟随当前会话默认模型',
                  modelLabelText: 'AI 模型',
                  effortLabelText: '思考强度',
                  modelsAvailable,
                  modelsError,
                }),
              ),
              h(
                'button',
                { className: 'xq-btn is-primary', style: { width: '100%' }, disabled: busy || !sessionId, onClick: startNew },
                busy ? '开局中…' : '开一盘新棋',
              ),
            )
          : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'xq-card', style: { padding: '8px 10px' } },
                h(
                  'div',
                  { className: 'xq-between' },
                  h(
                    'span',
                    { className: `xq-badge ${match.turn === 'r' ? 'red' : 'black'}` },
                    match.over ? '已终局' : `轮到：${match.turnCn}`,
                  ),
                  match.boardState?.check && !match.over ? h('span', { className: 'xq-badge warn' }, '将军！') : null,
                  h('span', { className: 'xq-dim' }, `第 ${match.plyCount} 手`),
                ),
                (() => {
                  const seatObj = binding?.agentSeat ? match.seats?.[binding.agentSeat] : null;
                  const label = formatModelWithEffort(seatObj?.modelLabel, seatObj?.reasoningEffort, models);
                  return label
                    ? h('div', { className: 'xq-dim', style: { marginTop: 4 } }, `AI：${label}`)
                    : null;
                })(),
                h(
                  'div',
                  { className: 'xq-dim', style: { marginTop: 6 } },
                  match.over
                    ? match.result
                    : match.mode === 'ai-vs-ai'
                      ? '当前会话正在参与机机对战（右侧栏为实时观战视角）'
                      : isHumanTurn
                        ? '请点击棋盘走子，或在聊天中发送中文记谱'
                        : '正在等待 AI 棋手思考并调用 xiangqi_move…',
                ),
              ),
              h(XiangqiBoard, {
                boardState: match.boardState,
                flipped,
                interactive: !!isHumanTurn && !busy,
                selectedFrom,
                onSelectFrom: setSelectedFrom,
                onMoveCoord: sendMove,
              }),
              h(
                'div',
                { className: 'xq-row' },
                match.mode === 'human' && !match.over
                  ? h('button', { className: 'xq-btn', disabled: busy || match.plyCount === 0, onClick: doUndo }, '悔棋')
                  : null,
                match.mode === 'human' && !match.over
                  ? h('button', { className: 'xq-btn is-danger', disabled: busy, onClick: doResign }, '认输')
                  : null,
                h('button', { className: 'xq-btn', disabled: busy, onClick: copyPgn }, '复制棋谱'),
                h('button', { className: 'xq-btn', onClick: () => setShowHistory((v) => !v) }, showHistory ? '收起招法' : '招法记录'),
                match.mode === 'human'
                  ? h('button', { className: 'xq-btn is-primary', disabled: busy, onClick: startNew }, '重开新局')
                  : null,
              ),
              showHistory
                ? h(
                    'div',
                    { className: 'xq-card' },
                    h(
                      'div',
                      { className: 'xq-history' },
                      ...(match.boardState?.history || []).slice().reverse().map((m) =>
                        h(
                          'div',
                          { key: m.no, className: 'xq-move-pill' },
                          h('span', null, `${m.no}. ${m.side} ${m.notation}`),
                          h('span', { className: 'xq-dim' }, `${m.coord}${m.captured ? ` 吃${m.captured}` : ''}`),
                        ),
                      ),
                    ),
                  )
                : null,
            ),
      );
      } catch (renderErr) {
        return h('div', { className: 'xq-root xq-side' },
          h('div', { className: 'xq-card xq-err' }, `右侧棋盘渲染异常：${renderErr?.message || renderErr}`),
        );
      }
    }

    // ── 左侧栏独立全页大厅组件 ───────────────────────────────────────────
    function LobbyPage(props) {
      useStyleOnce();
      const uiWorkspace = props.uiWorkspace;
      const openSessionFn = props.openSession;

      const [tab, setTab] = React.useState('spectate'); // spectate | ai-match | personas
      const [matches, setMatches] = React.useState([]);
      const [selectedMatchId, setSelectedMatchId] = React.useState('');
      const [activeMatch, setActiveMatch] = React.useState(null);
      const [personas, setPersonas] = React.useState([]);
      const [provider, setProvider] = React.useState(null);
      const [sessions, setSessions] = React.useState([]);
      const [workspaces, setWorkspaces] = React.useState([]);
      const [defaultModel, setDefaultModel] = React.useState(null);
      const [models, setModels] = React.useState([]);
      const [modelsAvailable, setModelsAvailable] = React.useState(true);
      const [modelsError, setModelsError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [flipped, setFlipped] = React.useState(false);
      const [selectedFrom, setSelectedFrom] = React.useState(null);
      const [confirmDeleteId, setConfirmDeleteId] = React.useState('');
      const [detailTick, setDetailTick] = React.useState(0);
      const detailSeqRef = React.useRef(0);
      const selectedMatchIdRef = React.useRef('');
      selectedMatchIdRef.current = selectedMatchId;
      const lobbyEventTimerRef = React.useRef(null);

      // 人机快速开局状态
      const [humanColor, setHumanColor] = React.useState('black');
      const [humanPersona, setHumanPersona] = React.useState('');
      const [humanWorkspace, setHumanWorkspace] = React.useState('');
      const [humanModel, setHumanModel] = React.useState('');
      const [humanEffort, setHumanEffort] = React.useState('');

      // 机机对战配置状态
      const [aiWorkspace, setAiWorkspace] = React.useState('');
      const [redMode, setRedMode] = React.useState('new');
      const [redSessionId, setRedSessionId] = React.useState('');
      const [redPersona, setRedPersona] = React.useState('');
      const [redModel, setRedModel] = React.useState('');
      const [redEffort, setRedEffort] = React.useState('');
      const [blackMode, setBlackMode] = React.useState('new');
      const [blackSessionId, setBlackSessionId] = React.useState('');
      const [blackPersona, setBlackPersona] = React.useState('');
      const [blackModel, setBlackModel] = React.useState('');
      const [blackEffort, setBlackEffort] = React.useState('');
      const [turnTimeoutSec, setTurnTimeoutSec] = React.useState(90);
      const [maxMisses, setMaxMisses] = React.useState(2);
      const [maxPlies, setMaxPlies] = React.useState(160);

      const loadModels = React.useCallback(async () => {
        try {
          const mod = await apiGet('/models');
          setModels(mod.options || []);
          setDefaultModel(mod.default || null);
          setModelsAvailable(mod.available !== false);
          setModelsError(mod.error || '');
        } catch (e) {
          setModelsAvailable(false);
          setModelsError(e?.message || '请求失败');
        }
      }, []);

      React.useEffect(() => {
        loadModels();
      }, [loadModels]);

      // 只拉取列表与元数据，绝不依赖 selectedMatchId，彻底避免旧闭包循环切换
      const loadMeta = React.useCallback(async () => {
        try {
          const [st, ss] = await Promise.all([
            apiGet('/state'),
            apiGet('/sessions'),
          ]);
          const list = st.matches || [];
          setMatches(list);
          setPersonas(st.personas || []);
          setProvider(st.provider || null);
          setSessions(ss.sessions || []);
          setWorkspaces(st.workspaces || []);

          if (st.personas?.length) {
            setHumanPersona((cur) => cur || st.personas[0].id);
            setRedPersona((cur) => cur || st.personas[0].id);
            setBlackPersona((cur) => cur || (st.personas[1] || st.personas[0]).id);
          }
          if (st.defaultWorkspaceId) {
            setHumanWorkspace((cur) => cur || st.defaultWorkspaceId);
            setAiWorkspace((cur) => cur || st.defaultWorkspaceId);
          }

          setSelectedMatchId((cur) => {
            if (cur && list.some((m) => m.id === cur)) return cur;
            return list[0]?.id || '';
          });
        } catch (e) {
          setNotice(`加载失败：${e.message}`);
        }
      }, []);

      React.useEffect(() => {
        loadMeta();
      }, [loadMeta]);

      React.useEffect(() => () => {
        if (lobbyEventTimerRef.current) clearTimeout(lobbyEventTimerRef.current);
      }, []);

      // 独立拉取当前选中对局详情（带竞态版本号守卫）
      React.useEffect(() => {
        if (!selectedMatchId) {
          setActiveMatch(null);
          return;
        }
        let cancelled = false;
        const seq = ++detailSeqRef.current;
        apiGet(`/match?matchId=${encodeURIComponent(selectedMatchId)}`)
          .then((detail) => {
            if (cancelled || seq !== detailSeqRef.current) return;
            if (detail?.match) setActiveMatch(detail.match);
          })
          .catch(() => {
            if (cancelled || seq !== detailSeqRef.current) return;
            setActiveMatch((cur) => (cur?.id === selectedMatchId ? null : cur));
          });
        return () => {
          cancelled = true;
        };
      }, [selectedMatchId, detailTick]);

      const refreshAll = React.useCallback((payload) => {
        loadMeta();
        if (!payload?.reason || payload.reason === 'manual') {
          loadModels();
        }
        if (!payload?.matchId || payload.matchId === selectedMatchIdRef.current || payload.reason === 'deleted' || payload.reason === 'poll') {
          setDetailTick((n) => n + 1);
        }
      }, [loadMeta, loadModels]);

      useXiangqiEvents(React.useCallback((payload) => {
        if (lobbyEventTimerRef.current) clearTimeout(lobbyEventTimerRef.current);
        lobbyEventTimerRef.current = setTimeout(() => {
          lobbyEventTimerRef.current = null;
          refreshAll(payload);
        }, 150);
      }, [refreshAll]));

      const jumpToSession = (sid) => {
        if (!sid) return;
        if (typeof openSessionFn === 'function') {
          openSessionFn(sid);
        } else if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
          uiWorkspace.openSession(sid);
        }
      };

      const startHumanDedicated = async (overridePersonaId) => {
        setBusy(true);
        setNotice('');
        try {
          const r = await apiPost('/human/new', {
            createNewSession: true,
            agentColor: humanColor,
            personaId: overridePersonaId || humanPersona,
            workspaceId: humanWorkspace,
            modelSelection: buildModelSelectionPayload(humanModel, humanEffort, defaultModel),
            notifyAgent: true,
          });
          setSelectedMatchId(r.match.id);
          setActiveMatch(r.match);
          setTab('spectate');
          setNotice(`已新建专用象棋会话 ${r.sessionId} 并开局！`);
          if (r.sessionId) jumpToSession(r.sessionId);
          refreshAll();
        } catch (e) {
          setNotice(`开局失败：${e.message}`);
        } finally {
          setBusy(false);
        }
      };

      const startAiMatch = async () => {
        setBusy(true);
        setNotice('');
        try {
          const r = await apiPost('/ai-match/start', {
            workspaceId: aiWorkspace,
            red: redMode === 'existing'
              ? { sessionId: redSessionId, personaId: redPersona, modelSelection: buildModelSelectionPayload(redModel, redEffort, defaultModel) }
              : { createNew: true, personaId: redPersona, modelSelection: buildModelSelectionPayload(redModel, redEffort, defaultModel) },
            black: blackMode === 'existing'
              ? { sessionId: blackSessionId, personaId: blackPersona, modelSelection: buildModelSelectionPayload(blackModel, blackEffort, defaultModel) }
              : { createNew: true, personaId: blackPersona, modelSelection: buildModelSelectionPayload(blackModel, blackEffort, defaultModel) },
            turnTimeoutMs: Number(turnTimeoutSec) * 1000,
            maxMisses: Number(maxMisses),
            maxPlies: Number(maxPlies),
          });
          setSelectedMatchId(r.match.id);
          setActiveMatch(r.match);
          setTab('spectate');
          setNotice(`机机对战「${r.match.title}」已开始，正在双会话交替推演！`);
          refreshAll();
        } catch (e) {
          setNotice(`发起机机对战失败：${e.message}`);
        } finally {
          setBusy(false);
        }
      };

      const controlAi = async (action) => {
        if (!activeMatch) return;
        setBusy(true);
        try {
          const r = await apiPost('/ai-match/control', { matchId: activeMatch.id, action });
          setActiveMatch(r.match);
          refreshAll();
        } catch (e) {
          setNotice(e.message);
        } finally {
          setBusy(false);
        }
      };

      const deleteMatchById = async (matchId) => {
        if (!matchId) return;
        setBusy(true);
        try {
          await apiPost('/match/delete', { matchId });
          setConfirmDeleteId('');
          if (selectedMatchId === matchId) {
            setSelectedFrom(null);
            setActiveMatch(null);
          }
          setNotice('已删除对局记录。');
          refreshAll();
        } catch (e) {
          setNotice(`删除失败：${e.message}`);
        } finally {
          setBusy(false);
        }
      };

      const seedPersonas = async () => {
        setBusy(true);
        try {
          const r = await apiPost('/personas/seed', { overwrite: false });
          setPersonas(r.personas || []);
          setProvider(r.provider || null);
          setNotice(
            r.seeded?.ok
              ? `已向 dsh-soul-md 导入 ${r.seeded.added.length} 张象棋人设卡（${r.seeded.existing.length} 张已保留）。`
              : r.seeded?.message || '同步完成',
          );
        } catch (e) {
          setNotice(`导入失败：${e.message}`);
        } finally {
          setBusy(false);
        }
      };

      const lobbyHumanMove = async (coord) => {
        if (!activeMatch) return;
        setBusy(true);
        setSelectedFrom(null);
        try {
          const r = await apiPost('/match/move', { matchId: activeMatch.id, move: coord });
          setActiveMatch(r.match);
          refreshAll();
        } catch (e) {
          setNotice(e.message);
        } finally {
          setBusy(false);
        }
      };

      try {
      const canClickBoard =
        activeMatch &&
        activeMatch.mode === 'human' &&
        !activeMatch.over &&
        activeMatch.status === 'playing' &&
        ((activeMatch.seats.red.kind === 'human' && activeMatch.turn === 'r') ||
          (activeMatch.seats.black.kind === 'human' && activeMatch.turn === 'b'));

      return h(
        'div',
        { className: 'xq-root xq-lobby' },
        h(
          'div',
          { className: 'xq-between' },
          h(
            'div',
            null,
            h('h1', { style: { margin: 0, fontSize: 20, fontWeight: 700 } }, '中国象棋大厅'),
            h('div', { className: 'xq-dim' }, '纯模型原生推理 + 共享规则裁判 · 零本地搜索评分 · 支持双会话机机对战与 dsh-soul-md 人设卡'),
          ),
          h(
            'div',
            { className: 'xq-tabs' },
            h('button', { className: `xq-tab ${tab === 'spectate' ? 'is-active' : ''}`, onClick: () => setTab('spectate') }, '对局与观战'),
            h('button', { className: `xq-tab ${tab === 'ai-match' ? 'is-active' : ''}`, onClick: () => setTab('ai-match') }, '机机对战'),
            h('button', { className: `xq-tab ${tab === 'personas' ? 'is-active' : ''}`, onClick: () => setTab('personas') }, '人设卡集成'),
          ),
        ),
        notice ? h('div', { className: 'xq-card', style: { marginTop: 12, borderColor: 'var(--xq-accent)' } }, notice) : null,

        tab === 'spectate'
          ? h(
              'div',
              { className: 'xq-lobby-grid' },
              // 左列：对局列表 + 快速新建人机
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                h(
                  'div',
                  { className: 'xq-card' },
                  h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '快速开启专用人机对局'),
                  h('div', { style: { marginBottom: 6 } },
                    h('div', { className: 'xq-dim', style: { marginBottom: 2 } }, '所属工作区'),
                    h('select', { className: 'xq-select', value: humanWorkspace, onChange: (e) => setHumanWorkspace(e.target.value) },
                      ...workspaces.map((w) => h('option', { key: w.id, value: w.id }, w.title)),
                      h('option', { value: '__ungrouped__' }, '未分组（不绑定工作区）'),
                    ),
                  ),
                  h('div', { style: { marginBottom: 6 } },
                    h('div', { className: 'xq-dim', style: { marginBottom: 2 } }, '执子与人设'),
                    h('select', { className: 'xq-select', value: humanColor, onChange: (e) => setHumanColor(e.target.value) },
                      h('option', { value: 'black' }, '我执红先行（AI 执黑）'),
                      h('option', { value: 'red' }, '我执黑后手（AI 执红先走）'),
                    ),
                  ),
                  h('div', { style: { marginBottom: 6 } },
                    h('select', { className: 'xq-select', value: humanPersona, onChange: (e) => setHumanPersona(e.target.value) },
                      ...personas.map((p) => h('option', { key: p.id, value: p.id }, p.cardName)),
                    ),
                  ),
                  h('div', { style: { marginBottom: 8 } },
                    h(ModelEffortPicker, {
                      models,
                      defaultModel,
                      modelKey: humanModel,
                      effort: humanEffort,
                      onModelChange: setHumanModel,
                      onEffortChange: setHumanEffort,
                      defaultOptionLabel: '系统默认模型',
                      modelLabelText: 'AI 模型',
                      effortLabelText: '思考强度',
                      compact: true,
                      modelsAvailable,
                      modelsError,
                    }),
                  ),
                  h('button', { className: 'xq-btn is-primary', style: { width: '100%' }, disabled: busy, onClick: () => startHumanDedicated() }, '新建专用象棋会话并开局'),
                ),
                h(
                  'div',
                  { className: 'xq-card' },
                  h('div', { className: 'xq-between', style: { marginBottom: 8 } },
                    h('strong', null, `对局列表 (${matches.length})`),
                    h('button', { className: 'xq-btn', onClick: () => refreshAll({ reason: 'manual' }) }, '刷新'),
                  ),
                  matches.length === 0
                    ? h('div', { className: 'xq-dim' }, '暂无对局记录')
                    : matches.map((m) =>
                        h(
                          'div',
                          {
                            key: m.id,
                            className: `xq-list-item ${m.id === selectedMatchId ? 'is-selected' : ''}`,
                          },
                          h(
                            'button',
                            {
                              className: 'xq-list-main',
                              onClick: () => {
                                setConfirmDeleteId('');
                                setSelectedMatchId(m.id);
                                setSelectedFrom(null);
                              },
                            },
                            h('div', { style: { fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.title || m.id),
                            h('div', { className: 'xq-dim', style: { marginTop: 2 } },
                              `${m.mode === 'ai-vs-ai' ? '机机' : '人机'} · ${m.status} · ${m.plyCount}手`),
                          ),
                          confirmDeleteId === m.id
                            ? h('div', { className: 'xq-row', style: { gap: 4, flexShrink: 0 } },
                                h('button', { className: 'xq-btn xq-btn-xs is-danger', disabled: busy, onClick: () => deleteMatchById(m.id) }, '确认'),
                                h('button', { className: 'xq-btn xq-btn-xs', disabled: busy, onClick: () => setConfirmDeleteId('') }, '取消'),
                              )
                            : h('button', {
                                className: 'xq-btn xq-btn-xs is-danger',
                                title: '删除对局',
                                disabled: busy,
                                onClick: () => setConfirmDeleteId(m.id),
                              }, '删除'),
                        ),
                      ),
                ),
              ),
              // 中列：实时大棋盘
              h(
                'div',
                { className: 'xq-card' },
                activeMatch
                  ? h(
                      React.Fragment,
                      null,
                      h(
                        'div',
                        { className: 'xq-between', style: { marginBottom: 10 } },
                        h('div', null,
                          h('div', { style: { fontWeight: 700, fontSize: 14 } }, activeMatch.title),
                          h('div', { className: 'xq-dim' },
                            activeMatch.over
                              ? activeMatch.result
                              : `当前轮次：${activeMatch.turnCn} · 状态：${activeMatch.status} · 第 ${activeMatch.plyCount} 手`),
                        ),
                        h('div', { className: 'xq-row' },
                          h('button', { className: 'xq-btn', onClick: () => setFlipped((v) => !v) }, '翻转'),
                          activeMatch.mode === 'ai-vs-ai' && activeMatch.status === 'playing'
                            ? h('button', { className: 'xq-btn', disabled: busy, onClick: () => controlAi('pause') }, '暂停')
                            : null,
                          activeMatch.mode === 'ai-vs-ai' && activeMatch.status === 'paused'
                            ? h('button', { className: 'xq-btn is-primary', disabled: busy, onClick: () => controlAi('resume') }, '继续')
                            : null,
                          activeMatch.mode === 'ai-vs-ai' && !activeMatch.over
                            ? h('button', { className: 'xq-btn is-danger', disabled: busy, onClick: () => controlAi('stop') }, '终止')
                            : null,
                          confirmDeleteId === activeMatch.id
                            ? h('button', { className: 'xq-btn is-danger', disabled: busy, onClick: () => deleteMatchById(activeMatch.id) }, '确认删除')
                            : h('button', { className: 'xq-btn is-danger', disabled: busy, onClick: () => setConfirmDeleteId(activeMatch.id) }, '删除对局'),
                        ),
                      ),
                      h(XiangqiBoard, {
                        boardState: activeMatch.boardState,
                        flipped,
                        interactive: !!canClickBoard && !busy,
                        selectedFrom,
                        onSelectFrom: setSelectedFrom,
                        onMoveCoord: lobbyHumanMove,
                      }),
                      h('div', { className: 'xq-row', style: { marginTop: 10 } },
                        activeMatch.seats?.red?.sessionId
                          ? h('button', { className: 'xq-btn', onClick: () => jumpToSession(activeMatch.seats.red.sessionId) }, `打开红方会话 (${activeMatch.seats.red.personaName || '红'}${activeMatch.seats.red.modelLabel ? ' · ' + formatModelWithEffort(activeMatch.seats.red.modelLabel, activeMatch.seats.red.reasoningEffort, models) : ''})`)
                          : null,
                        activeMatch.seats?.black?.sessionId
                          ? h('button', { className: 'xq-btn', onClick: () => jumpToSession(activeMatch.seats.black.sessionId) }, `打开黑方会话 (${activeMatch.seats.black.personaName || '黑'}${activeMatch.seats.black.modelLabel ? ' · ' + formatModelWithEffort(activeMatch.seats.black.modelLabel, activeMatch.seats.black.reasoningEffort, models) : ''})`)
                          : null,
                      ),
                    )
                  : h('div', { className: 'xq-dim', style: { padding: 30, textAlign: 'center' } }, '请从左侧选择对局，或新建一场人机/机机对战。'),
              ),
              // 右列：双方对话流 + 棋谱
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                h(
                  'div',
                  { className: 'xq-card' },
                  h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '对局发言流'),
                  !activeMatch?.chatter?.length
                    ? h('div', { className: 'xq-dim' }, '暂无对局发言（机机对战每手 AI 回复会自动采集于此）')
                    : h(
                        'div',
                        { className: 'xq-chatter' },
                        ...activeMatch.chatter.slice().reverse().map((c, idx) =>
                          h(
                            'div',
                            { key: c.id || `${c.at}-${idx}`, className: `xq-chat-msg ${c.color === 'r' ? 'is-red' : 'is-black'}` },
                            h('div', { className: 'xq-between', style: { marginBottom: 5 } },
                              h('span', { className: `xq-badge ${c.color === 'r' ? 'red' : 'black'}` },
                                `${c.side} · ${c.personaName || ''}${c.modelLabel ? ' · ' + formatModelWithEffort(c.modelLabel, c.reasoningEffort, models) : ''}`),
                              h('span', { className: 'xq-dim' }, `${c.ply ? `第${c.ply}手 · ` : ''}${c.notation || ''}`),
                            ),
                            h('div', { style: { whiteSpace: 'pre-wrap' } }, c.text),
                          ),
                        ),
                      ),
                ),
                h(
                  'div',
                  { className: 'xq-card' },
                  h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '走法记录'),
                  !activeMatch?.boardState?.history?.length
                    ? h('div', { className: 'xq-dim' }, '尚无走法')
                    : h(
                        'div',
                        { className: 'xq-history' },
                        ...activeMatch.boardState.history.slice().reverse().map((m) =>
                          h('div', { key: m.no, className: 'xq-move-pill' },
                            h('span', null, `${m.no}. ${m.side} ${m.notation}`),
                            h('span', { className: 'xq-dim' }, `${m.coord}${m.captured ? ` 吃${m.captured}` : ''}`),
                          ),
                        ),
                      ),
                ),
              ),
            )
          : null,

        tab === 'ai-match'
          ? h(
              'div',
              { className: 'xq-card', style: { marginTop: 14, maxWidth: 820 } },
              h('h2', { style: { margin: '0 0 8px', fontSize: 16 } }, '发起机机双会话对战'),
              h('div', { className: 'xq-dim', style: { marginBottom: 14 } },
                '插件裁判通过 DSH 原生 sessionController.prompt / wait 驱动两个独立会话交替下棋。推荐选择「自动新建专用象棋会话」，可分别指定不同人设与不同模型对弈。'),
              h('div', { style: { marginBottom: 14, maxWidth: 420 } },
                h('div', { className: 'xq-dim', style: { marginBottom: 4 } }, '新建对局所属工作区'),
                h('select', { className: 'xq-select', value: aiWorkspace, onChange: (e) => setAiWorkspace(e.target.value) },
                  ...workspaces.map((w) => h('option', { key: w.id, value: w.id }, w.title)),
                  h('option', { value: '__ungrouped__' }, '未分组（不绑定工作区）'),
                ),
              ),
              h(
                'div',
                { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12, marginBottom: 14 } },
                // 红方设置
                h(
                  'div',
                  { className: 'xq-card' },
                  h('div', { style: { fontWeight: 700, marginBottom: 8, color: '#c93b2b' } }, '红方（先手）'),
                  h('select', { className: 'xq-select', style: { marginBottom: 8 }, value: redMode, onChange: (e) => setRedMode(e.target.value) },
                    h('option', { value: 'new' }, '自动新建专用象棋会话（推荐）'),
                    h('option', { value: 'existing' }, '选择已有会话'),
                  ),
                  redMode === 'existing'
                    ? h('select', { className: 'xq-select', style: { marginBottom: 8 }, value: redSessionId, onChange: (e) => setRedSessionId(e.target.value) },
                        h('option', { value: '' }, '-- 请选择红方会话 --'),
                        ...sessions.map((s) => h('option', { key: s.sessionId, value: s.sessionId }, `${s.title} (${s.sessionId.slice(0, 12)})`)),
                      )
                    : null,
                  h('select', { className: 'xq-select', style: { marginBottom: 8 }, value: redPersona, onChange: (e) => setRedPersona(e.target.value) },
                    ...personas.map((p) => h('option', { key: p.id, value: p.id }, p.cardName)),
                  ),
                  h(ModelEffortPicker, {
                    models,
                    defaultModel,
                    modelKey: redModel,
                    effort: redEffort,
                    onModelChange: setRedModel,
                    onEffortChange: setRedEffort,
                    defaultOptionLabel: '系统默认模型',
                    modelLabelText: '模型',
                    effortLabelText: '思考强度',
                    compact: true,
                    modelsAvailable,
                    modelsError,
                  }),
                ),
                // 黑方设置
                h(
                  'div',
                  { className: 'xq-card' },
                  h('div', { style: { fontWeight: 700, marginBottom: 8 } }, '黑方（后手）'),
                  h('select', { className: 'xq-select', style: { marginBottom: 8 }, value: blackMode, onChange: (e) => setBlackMode(e.target.value) },
                    h('option', { value: 'new' }, '自动新建专用象棋会话（推荐）'),
                    h('option', { value: 'existing' }, '选择已有会话'),
                  ),
                  blackMode === 'existing'
                    ? h('select', { className: 'xq-select', style: { marginBottom: 8 }, value: blackSessionId, onChange: (e) => setBlackSessionId(e.target.value) },
                        h('option', { value: '' }, '-- 请选择黑方会话 --'),
                        ...sessions.map((s) => h('option', { key: s.sessionId, value: s.sessionId }, `${s.title} (${s.sessionId.slice(0, 12)})`)),
                      )
                    : null,
                  h('select', { className: 'xq-select', style: { marginBottom: 8 }, value: blackPersona, onChange: (e) => setBlackPersona(e.target.value) },
                    ...personas.map((p) => h('option', { key: p.id, value: p.id }, p.cardName)),
                  ),
                  h(ModelEffortPicker, {
                    models,
                    defaultModel,
                    modelKey: blackModel,
                    effort: blackEffort,
                    onModelChange: setBlackModel,
                    onEffortChange: setBlackEffort,
                    defaultOptionLabel: '系统默认模型',
                    modelLabelText: '模型',
                    effortLabelText: '思考强度',
                    compact: true,
                    modelsAvailable,
                    modelsError,
                  }),
                ),
              ),
              h(
                'div',
                { className: 'xq-row', style: { marginBottom: 14 } },
                h('label', { className: 'xq-dim' }, '单步超时(秒) ',
                  h('input', { className: 'xq-input', type: 'number', style: { width: 80, display: 'inline-block' }, value: turnTimeoutSec, onChange: (e) => setTurnTimeoutSec(e.target.value) }),
                ),
                h('label', { className: 'xq-dim' }, '连续未落子判负 ',
                  h('input', { className: 'xq-input', type: 'number', style: { width: 70, display: 'inline-block' }, value: maxMisses, onChange: (e) => setMaxMisses(e.target.value) }),
                ),
                h('label', { className: 'xq-dim' }, '最大步数(和棋) ',
                  h('input', { className: 'xq-input', type: 'number', style: { width: 80, display: 'inline-block' }, value: maxPlies, onChange: (e) => setMaxPlies(e.target.value) }),
                ),
              ),
              h('button', { className: 'xq-btn is-primary', disabled: busy, onClick: startAiMatch }, busy ? '正在启动双方会话…' : '开赛并在观战台实时观看'),
            )
          : null,

        tab === 'personas'
          ? h(
              'div',
              { style: { marginTop: 14 } },
              h(
                'div',
                { className: 'xq-card xq-between' },
                h('div', null,
                  h('div', { style: { fontWeight: 700 } }, `人设后端：${provider?.name || '检测中'}`),
                  h('div', { className: 'xq-dim' },
                    provider?.available
                      ? `已接入开源插件 dsh-soul-md（当前库内 ${provider.cardCount} 张角色卡）。你可以一键把原版 7 套象棋人设同步进 soul-md，并在其设置页自由修改或新建卡片。`
                      : '未检测到 dsh-soul-md，当前使用内置象棋人设卡回退。'),
                ),
                h('button', { className: 'xq-btn is-primary', disabled: busy, onClick: seedPersonas }, '导入/同步 7 套象棋人设卡到 soul-md'),
              ),
              h(
                'div',
                { className: 'xq-persona-grid' },
                ...personas.map((p) =>
                  h(
                    'div',
                    { key: p.id, className: 'xq-card', style: { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 8 } },
                    h('div', null,
                      h('div', { className: 'xq-between' },
                        h('strong', null, p.cardName),
                        h('span', { className: `xq-badge ${p.inSoulMd ? 'ok' : ''}` }, p.inSoulMd ? 'soul-md' : '未导入'),
                      ),
                      h('div', { className: 'xq-dim', style: { marginTop: 4 } }, p.styleLabel || '人设卡'),
                      h('div', { style: { fontSize: 12, marginTop: 6 } }, p.desc),
                    ),
                    h('button', { className: 'xq-btn', disabled: busy, onClick: () => startHumanDedicated(p.id) }, '用此人设新建人机对局'),
                  ),
                ),
              ),
            )
          : null,
      );
      } catch (renderErr) {
        return h('div', { className: 'xq-root xq-lobby' },
          h('div', { className: 'xq-card xq-err' }, `象棋大厅渲染异常：${renderErr?.message || renderErr}`),
        );
      }
    }

    // ── 图标 ──────────────────────────────────────────────────────────────
    function XiangqiIcon({ size = 16 }) {
      return h(
        'svg',
        {
          'data-dsh-panel-entry': PLUGIN_ID,
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.7',
          'aria-hidden': 'true',
        },
        h('circle', { cx: 12, cy: 12, r: 9.5 }),
        h('path', { d: 'M8 8h8M8 12h8M8 16h8M12 6v12' }),
      );
    }

    // ── 客户端插件挂载 ────────────────────────────────────────────────────
    const inject = ['slots', 'layout', 'sidebarRightTabs', 'sidebarRight'];

    function apply(ctx) {
      ctx.effect(() => {
        const slots = ctx.slots;
        const disposers = [];

        // 1. 右侧栏标签页定义与 Body
        try {
          if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === 'function') {
            disposers.push(
              ctx.sidebarRightTabs.register({
                id: PLUGIN_ID,
                kind: TAB_KIND,
                keepMounted: true,
                priority: 'extension',
                title: () => '中国象棋',
                guide: [
                  {
                    id: 'board',
                    order: 35,
                    title: () => '中国象棋',
                    description: () => '纯模型对弈与交互式 SVG 棋盘',
                    icon: XiangqiIcon,
                  },
                ],
              }),
            );
          }
          disposers.push(
            slots.inject('sidebar.right.pane.tab', () =>
              slots.register(
                {
                  name: 'sidebar.right.pane.tab',
                  key: PLUGIN_ID,
                  inject: (sessionId) => ({ boundSessionId: sessionId }),
                },
                RightSidebarBody,
              ),
            ),
          );
        } catch (err) {
          console.warn('[dsh-xiangqi] 右侧栏棋盘注册失败', err);
        }

        // 2. 左侧栏入口与主页面大厅
        try {
          disposers.push(
            slots.inject('sidebar.panellist', () =>
              slots.register(
                { name: 'sidebar.panellist', id: PLUGIN_ID, order: PANEL_ORDER, label: () => '象棋大厅' },
                XiangqiIcon,
              ),
            ),
          );
          disposers.push(
            slots.inject('main', () =>
              slots.register(
                {
                  name: 'main',
                  key: PLUGIN_ID,
                  inject: () => ({
                    uiWorkspace: ctx.reflect?.get?.('uiWorkspace', false) || ctx.uiWorkspace || null,
                    openSession: (sid) => {
                      const uw = ctx.reflect?.get?.('uiWorkspace', false) || ctx.uiWorkspace;
                      if (uw && typeof uw.openSession === 'function') {
                        uw.openSession(sid);
                        const tryOpenTab = (delays) => {
                          if (!delays.length) return;
                          setTimeout(() => {
                            try {
                              if (typeof ctx.sidebarRight?.openTab === 'function') {
                                ctx.sidebarRight.openTab(TAB_KIND);
                                return;
                              }
                            } catch {
                              /* 会话尚未挂载完成，继续重试 */
                            }
                            try {
                              if (typeof ctx.sidebarRight?.openTabIn === 'function') {
                                ctx.sidebarRight.openTabIn(sid, TAB_KIND);
                                return;
                              }
                            } catch {
                              /* 继续重试 */
                            }
                            tryOpenTab(delays.slice(1));
                          }, delays[0]);
                        };
                        tryOpenTab([220, 450, 800]);
                      }
                    },
                  }),
                },
                LobbyPage,
              ),
            ),
          );
        } catch (err) {
          console.warn('[dsh-xiangqi] 象棋大厅注册失败', err);
        }

        return () => {
          sharedEvents.disconnect();
          for (const d of disposers.splice(0)) {
            try {
              if (typeof d === 'function') d();
            } catch {
              /* ignore */
            }
          }
        };
      }, 'dsh-xiangqi: client');
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
