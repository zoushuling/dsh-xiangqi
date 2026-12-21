# 更新日志

## [0.6.1] - 2026-12-21

兼容 DSH 客户端图形界面「插件 → + 添加插件」安装流程与 **Desktop (Electron) + Web** 双端运行时。

### 变更
- **载体无关双端传输**：宿主移除对 `webServer` 的强依赖（`inject = ['tools', 'commands', 'systemPrompt']`），改为在 `ctx.inject(['connection'])` 下通过 `ctx.connection.fetch.register` 注册 17 条精确 Fetch 路由（自动复用会话认证与信任边界，并保留精简环境 `webServer` 回退）。
- **Desktop Electron SSE 适配**：前端 API 基础路径改为文档相对 `'api/dsh-xiangqi'`，全面接入 `globalThis.__DSH_TRANSPORT__.fetch`；在桌面端通过 `ReadableStream` 解析 SSE 帧并在卸载/退订时干净断开，在 Web 端保留 `EventSource` 与指数退避重连。
- **安装器与元数据规范**：补齐 `publishConfig.access = "public"`、`dsh.manifestVersion = 1`，将 `engines.dsh` / `dsh.compatibility.dsh` / `peerDependencies` 范围对齐为 `>=0.2.0-rc.2 || >=0.2.1-rc.1 || >=0.2.2-rc.1`（兼容 strict 与 prerelease semver 检查）。
- **插件详情多语言文档**：在 `locale/zh.json` 与 `locale/en.json` 中声明 `meta.detail`（指向 `README.md` 与新增的 `README.en.md`），并将 DSH GUI「+ 添加插件」安装引导置于文档首屏。

## [0.6.0] - 2026-12-21

首个独立自包含 DSH 插件仓库版本（从 [ai-chinese-chess](https://github.com/zoushuling/ai-chinese-chess) 拆分独立发布）。

### 新增
- 完整内聚纯规则引擎 `lib/engine.js` 与 7 套内置人设定义 `lib/personas.js`，彻底消除跨目录依赖，满足 `npm` / `github:` 直接安装规范。
- 补齐 `dsh.compatibility`、`keywords`、`exports`、`files`、`LICENSE`、GitHub Actions CI 与 `npm pack --dry-run` 校验。
- 包含双入口 Web GUI（「中国象棋」右侧栏标签页 +「象棋大厅」主面板）、跨模型/工作区机机编排器、`dsh-soul-md` 人设桥接及 8 项关键 Loop 边界加固。
