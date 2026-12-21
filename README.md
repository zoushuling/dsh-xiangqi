# dsh-xiangqi

DeepSeek Harness（DSH）官方插件生态下的中国象棋插件：**纯规则裁判 · 零搜索引擎评分 · 双会话机机对战 · 交互式 SVG 棋盘 · `dsh-soul-md` 人设卡集成**。

> 原独立网页版仓库现定位为免安装在线试玩版：[zoushuling.github.io/ai-chinese-chess](https://zoushuling.github.io/ai-chinese-chess)

## 安装方式

```bash
# 从 npm 安装（发布后可用）
dsh plugin add dsh-xiangqi

# 或直接从 GitHub 仓库安装
dsh plugin add github:zoushuling/dsh-xiangqi

# 指定 profile（如 web 或 desktop）
dsh plugin --profile web add github:zoushuling/dsh-xiangqi
```

### 配套依赖说明：`dsh-soul-md`（可选但强烈推荐）

本插件的人设卡生态基于开源插件 [**`dsh-soul-md`**](https://github.com/Scorp1o117/dsh-soul-md)（`>=0.16.0`，已在 `package.json` 的 `peerDependencies` 中标注为可选依赖）：

```bash
dsh plugin add dsh-soul-md
# 或指定 profile
dsh plugin --profile web add dsh-soul-md
```

- **已安装 `dsh-soul-md`**：可将内置 7 套象棋人设卡一键幂等导入卡片库、自由编辑/新建自定义角色卡上桌对弈，并自动通过 `memory.disabledCards` 隔离全局长期记忆。
- **未安装 `dsh-soul-md`**：插件仍可正常运行，会自动降级使用内置的 7 套象棋人设（通过会话级 `systemPrompt.context` 注入）。

安装完成后重启对应的 DSH Web UI / Desktop 即可在：
- **左侧栏「象棋大厅」**：管理对局、发起跨模型/跨人设机机对战、指定工作区归属、观战游标分段发言流、同步 `dsh-soul-md` 人设卡。
- **任意象棋会话右侧栏「中国象棋」**：SVG 点选走子、翻转视角、悔棋、认输、展开招法记录与复制 PGN 棋谱。

## 核心特性

1. **零本地搜索引擎**：包内仅内置纯规则核心 `lib/engine.js`，完全移除 `ai.js` / `book.js` 及候选评分提示；采用四层纯规则裁判（伪走法生成 → 自将/照面过滤 → 三次长将禁手 → 中文记谱/坐标白名单与三次重复局面和棋），彻底释放大模型原生棋理推演能力。
2. **专用 Preset 与零污染隔离**：象棋工具通过 `when` 条件注册，普通编码会话完全不可见、零 KV Cache 污染。
3. **双会话机机对战编排器**：通过 DSH 原生 `sessionController.prompt / wait / cancel` 驱动两个独立会话交替对弈，可分别为红黑双方选定不同模型与不同人设，按游标独立采集每步发言并支持暂停、继续、终止与删除。
4. **开源人设卡生态 `dsh-soul-md` 联动**：内置 7 套经典象棋人设卡（`lib/personas.js`），支持一键幂等同步到 `dsh-soul-md`、自动通过 `memory.disabledCards` 隔离全局长期记忆、冲突自动重试；未安装时优雅降级。

## 本地开发与验证

```bash
npm test
npm pack --dry-run
```

## License

MIT
