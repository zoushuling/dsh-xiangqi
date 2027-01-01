# dsh-xiangqi

DeepSeek Harness（DSH）生态下的中国象棋原生插件（**Web & Desktop 双端通用**）：**纯规则裁判 · 零搜索引擎评分 · 双会话机机对战 · 交互式 SVG 棋盘 · `dsh-soul-md` 人设卡集成**。

> 原独立网页版仓库现定位为免安装在线试玩版（V0.7.0）：[zoushuling.github.io/ai-chinese-chess](https://zoushuling.github.io/ai-chinese-chess)  
> [English Documentation](./README.en.md)

## 安装方式

### 方式一：DSH 客户端图形界面一键安装（推荐）

打开 **DeepSeek Harness（桌面端或 Web UI）→ 插件 → `+ 添加插件`**，在输入框中填入以下任意一种地址并点击「安装」：

- **GitHub 仓库地址（立即可用）**：
  ```text
  https://github.com/zoushuling/dsh-xiangqi
  ```
- **本地目录路径（离线/开发模式）**：
  ```text
  D:\工作表\网页小游戏\dsh-xiangqi
  ```
- **npm 作用域包名（官方推荐，发布到 npm 后支持「中国大陆镜像源」）**：
  ```text
  @zoushuling/dsh-xiangqi
  ```

> 提示：无作用域的 `dsh-xiangqi` 已被他人占位，本插件的官方 npm 包名为 `@zoushuling/dsh-xiangqi`；通过 GitHub 仓库安装时需本机可访问 GitHub（或已配置 Git 代理），使用国内镜像源请直接填写 `@zoushuling/dsh-xiangqi`。

### 方式二：命令行安装

```bash
# 直接从 GitHub 仓库安装（Web / Desktop 通用）
dsh plugin add https://github.com/zoushuling/dsh-xiangqi
# 或简写
dsh plugin add github:zoushuling/dsh-xiangqi

# 从 npm 安装（官方作用域包名）
dsh plugin add @zoushuling/dsh-xiangqi

# 指定 profile（如 web 或 desktop）
dsh plugin --profile web add https://github.com/zoushuling/dsh-xiangqi
```

### 配套依赖说明：`dsh-soul-md`（可选但强烈推荐）

本插件的人设卡生态基于开源插件 [**`dsh-soul-md`**](https://github.com/Scorp1o117/dsh-soul-md)（`>=0.16.0`，已在 `package.json` 的 `peerDependencies` 中标注为可选依赖）。同样可以在 **「插件 → + 添加插件」** 中选择「中国大陆镜像源」填入 `dsh-soul-md` 安装，或使用命令行：

```bash
dsh plugin add dsh-soul-md
# 或指定 profile
dsh plugin --profile web add dsh-soul-md
```

- **已安装 `dsh-soul-md`**：可将内置 7 套象棋人设卡一键幂等导入卡片库、自由编辑/新建自定义角色卡上桌对弈，并自动通过 `memory.disabledCards` 隔离全局长期记忆。
- **未安装 `dsh-soul-md`**：插件仍可正常运行，会自动降级使用内置的 7 套象棋人设（通过会话级 `systemPrompt.context` 注入）。

## 使用入口

安装并启用后（无 HMR 时重启 DSH 生效）即可在：
- **左侧栏「象棋大厅」**：管理对局、发起跨模型/跨人设机机对战、指定工作区归属、观战游标分段发言流、同步 `dsh-soul-md` 人设卡。
- **任意象棋会话右侧栏「中国象棋」**：SVG 点选走子、翻转视角、悔棋、认输、展开招法记录与复制 PGN 棋谱。

## 核心特性

1. **Web & Desktop 双端载体无关架构**：宿主仅依赖 `tools` / `commands` / `systemPrompt` 核心服务，通过 DSH 官方 `ctx.connection.fetch.register` 挂载 17 条精确 Fetch 路由（自动复用会话认证与信任边界）；前端使用文档相对路径 `api/dsh-xiangqi` 与 `window.__DSH_TRANSPORT__.fetch` 流式 SSE，桌面端 Electron 与 Web UI 无缝互通。
2. **零本地搜索引擎**：包内仅内置纯规则核心 `lib/engine.js`，完全移除 `ai.js` / `book.js` 及候选评分提示；采用四层纯规则裁判（伪走法生成 → 自将/照面过滤 → 三次长将禁手 → 中文记谱/坐标白名单与三次重复局面和棋），彻底释放大模型原生棋理推演能力。
3. **专用 Preset 与零污染隔离**：象棋工具通过 `when` 条件注册，普通编码会话完全不可见、零 KV Cache 污染。
4. **双会话机机对战编排器**：通过 DSH 原生 `sessionController.prompt / wait / cancel` 驱动两个独立会话交替对弈，可分别为红黑双方选定不同模型与不同人设，按游标独立采集每步发言并支持暂停、继续、终止与删除。
5. **开源人设卡生态 `dsh-soul-md` 联动**：内置 7 套经典象棋人设卡（`lib/personas.js`），支持一键幂等同步到 `dsh-soul-md`、自动通过 `memory.disabledCards` 隔离全局长期记忆、冲突自动重试；未安装时优雅降级。

## 本地开发与验证

```bash
npm test
npm pack --dry-run
```

## License

MIT
