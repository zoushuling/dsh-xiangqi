# dsh-xiangqi

Chinese Chess (Xiangqi) native plugin for **DeepSeek Harness (DSH)** (**Web & Desktop compatible**): **pure rule adjudication, zero local search engine evaluation, dual-session AI-vs-AI orchestration, interactive SVG board panels, and `dsh-soul-md` persona integration**.

> Zero-install web demo (V0.7.0): [zoushuling.github.io/ai-chinese-chess](https://zoushuling.github.io/ai-chinese-chess)  
> [中文文档](./README.md)

## Installation

### Option 1: One-click via DSH GUI (Recommended)

Open **DeepSeek Harness (Desktop or Web UI) → Plugins → `+ Add plugin`**, enter any of the following, and click **Install**:

- **GitHub repository URL (ready now)**:
  ```text
  https://github.com/zoushuling/dsh-xiangqi
  ```
- **Local directory path (offline / dev)**:
  ```text
  /path/to/dsh-xiangqi
  ```
- **npm scoped package name (recommended; supports mainland China mirror once published to npm)**:
  ```text
  @zoushuling/dsh-xiangqi
  ```

> Note: the unscoped `dsh-xiangqi` name is reserved by another package; `@zoushuling/dsh-xiangqi` is the official npm package name for this plugin.

### Option 2: CLI

```bash
# Install directly from GitHub
dsh plugin add https://github.com/zoushuling/dsh-xiangqi
# or shorthand
dsh plugin add github:zoushuling/dsh-xiangqi

# Install from npm (official scoped package)
dsh plugin add @zoushuling/dsh-xiangqi

# Target a specific profile (web or desktop)
dsh plugin --profile web add https://github.com/zoushuling/dsh-xiangqi
```

### Optional Companion Plugin: `dsh-soul-md`

Persona card management integrates with [**`dsh-soul-md`**](https://github.com/Scorp1o117/dsh-soul-md) (`>=0.16.0`, declared as an optional `peerDependency`). Install it from the same **Plugins → `+ Add plugin`** dialog using `dsh-soul-md`, or via CLI:

```bash
dsh plugin add dsh-soul-md
```

- **With `dsh-soul-md`**: Idempotently import 7 built-in Xiangqi persona cards, customize or create new characters, and automatically isolate global long-term memory via `memory.disabledCards`.
- **Without `dsh-soul-md`**: Gracefully falls back to the 7 built-in personas injected via `systemPrompt.context`.

## Features

1. **Web & Desktop Carrier-Neutral Transport**: Host registers 17 exact Fetch routes via `ctx.connection.fetch.register` without hard-depending on `webServer`; client uses document-relative `api/dsh-xiangqi` routes and `window.__DSH_TRANSPORT__.fetch` (with streaming SSE fallback to `EventSource`).
2. **Zero Local Search Engine**: Bundles only the pure-rule core `lib/engine.js` with four-layer adjudication (pseudo-legal generation → self-check/flying-general filter → perpetual check ban → Chinese/coordinate whitelist & threefold repetition draw).
3. **Zero Context Pollution**: Registers `xiangqi_*` tools behind a `when` guard so ordinary coding sessions never see them or lose KV cache hits.
4. **Dual-Session AI-vs-AI Orchestrator**: Drives two independent DSH sessions with different models and personas, cursor-based per-ply chatter capture, pause/resume/stop/delete controls, and workspace assignment.
5. **Interactive SVG Panels**: Both a right-sidebar board tab inside chess sessions and a dedicated left-sidebar **Xiangqi Lobby** (`象棋大厅`).

## Development

```bash
npm test
npm pack --dry-run
```

## License

MIT
