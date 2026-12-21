# 更新日志

## [0.6.0] - 2026-12-21

首个独立自包含 DSH 插件仓库版本（从 [ai-chinese-chess](https://github.com/zoushuling/ai-chinese-chess) 拆分独立发布）。

### 新增
- 完整内聚纯规则引擎 `lib/engine.js` 与 7 套内置人设定义 `lib/personas.js`，彻底消除跨目录依赖，满足 `npm` / `github:` 直接安装规范。
- 补齐 `dsh.compatibility`、`keywords`、`exports`、`files`、`LICENSE`、GitHub Actions CI 与 `npm pack --dry-run` 校验。
- 包含双入口 Web GUI（「中国象棋」右侧栏标签页 +「象棋大厅」主面板）、跨模型/工作区机机编排器、`dsh-soul-md` 人设桥接及 8 项关键 Loop 边界加固。
