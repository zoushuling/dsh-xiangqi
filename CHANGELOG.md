# 更新日志

## [0.6.4] - 2027-01-01

迁移为 npm 作用域包名 `@zoushuling/dsh-xiangqi`（无作用域 `dsh-xiangqi` 已被他人占位）。

### 变更
- **包名与模块 ID 更新**：将 `package.json` 的 `name`、`cordis.patch.yml` 的插件引用以及 `client/client.js` 中 `window.__ModuleLoader__.load` 的 `id` 同步更新为 `@zoushuling/dsh-xiangqi`。
- **数据与路由完全兼容**：内部 API 路由前缀 `/api/dsh-xiangqi/*`、`PLUGIN_ID` 与本地对局存储目录 `$DSH_HOME/dsh-xiangqi` 保持不变，已有棋局无缝保留。
- **文档与测试更新**：中英文 README 的 GUI / CLI 安装示例切换为 `@zoushuling/dsh-xiangqi`，并补充包名一致性断言。

## [0.6.3] - 2026-12-29

修复 DSH `0.4.0-rc.1` 升级后的模型/思考强度目录与工作区路径兼容问题。

### 修复
- **三层模型目录兼容**：`listModels()` 依次适配 `modelController.catalog()`（DSH `0.4.0+`）、`sessionController.modelCatalog()`（DSH `0.2.x`）与直接 `llm` + `agentDefaultModel` 注册表回退（单服务商异常不影响其他分组），彻底修复升级后模型与思考强度下拉框为空的问题。
- **工作区目录兼容**：`listWorkspaces()` 兼容 DSH `0.4.0+` 的 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`，并修复查找默认象棋工作区时 `title || path` 短路漏查 `path` 的问题。
- **兼容声明更新**：`engines.dsh` / `dsh.engines.dsh` / `dsh.compatibility.dsh` / `peerDependencies["@deepseek-ai/dsh"]` 扩展为 `>=0.2.0-rc.2 || >=0.2.1-rc.1 || >=0.2.2-rc.1 || >=0.3.0-rc.1 || >=0.4.0-rc.1`。
- **前端刷新与提示**：`RightSidebarBody` 与 `LobbyPage` 抽出 `loadModels()`，点击「刷新」及面板重新可见且列表为空时自动重载模型目录；目录不可用时给出明确提示。
- **测试覆盖**：新增 `0.4.0+` `modelController.catalog()`、`llm` 直读回退、`environments.mainDirectory()` 及 `0.4.0-rc.1` / `0.4.0` semver 断言（25 项测试全绿）。

## [0.6.2] - 2026-12-28

支持按模型供应商上报的思考强度动态选择推理等级，直通 DSH 原生 `selectModel` 接口。

### 新增
- **思考强度目录透传**：宿主 `listModels()` 透传 DSH `sessionController.modelCatalog()` 上报的思考强度元数据（`efforts` / `defaultEffort` / `reasoning` / `defaultKey`）。
- **原生参数传递与持久化**：`normalizeModelSpec()` 与 `applyModelSelection()` 兼容字符串及带 `reasoningEffort` 的对象入参（空值自动省略），完整传递给 DSH 原生 `sessionController.selectModel()`，并在对局座位与机机发言流中持久化展示。
- **前端 `ModelEffortPicker` 组件**：模型下拉框按供应商 `<optgroup>` 分组，切换模型自动重置思考强度并动态渲染该模型可选档位与描述（无可选档位时禁用提示），已覆盖右侧栏人机开局、大厅快速新建人机以及机机对战红黑双侧共 4 处表单。
- **测试覆盖**：补齐带/不带 `reasoning.efforts` 模型的 mock 与断言，覆盖目录透传、多种 `modelSelection` 入参形态与机机红黑差异化思考强度（24 项测试全绿）。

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
