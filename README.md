# router-agent (`ra`)

轻量、单入口、多工作区的 Router-Agent CLI，底层基于 **`pi` CLI**，自动完成工作区发现、Session 复用/新建/带摘要延续决策与流式派发。

## 核心特性

- **三层高准确路由**：
  - Layer 0：可选显式覆写（`@项目名`、`#new`、`#s01`、“继续刚才那个”）确定性短路；
  - Layer 1：自动扫描工作区画像（元信息 + 技术栈 + 近期 Git 分支/提交/变更路径）与活跃 Session 状态卡；
  - Layer 2：结构化 Rubric + Top-2 竞争差（Margin）+ 代码侧确定性校准，高置信直发、低置信 1-click 确认。
- **自动防上下文腐化**：命中超长轮次 Session 时自动转为 `carry_over`，新建干净会话并注入精简前情摘要。
- **极简操作体验**：日常只需 `ra "你的需求"` 或进入常驻 REPL `ra`；分错时 `ra --fix` 一键重派；需要深度交互时 `ra attach` 无缝切入原生 `pi` TUI。

## 安装与构建

需要 Node.js `>= 24.0.0`、`pnpm` 和本地已安装的 `pi` CLI。

```bash
pnpm install
pnpm build
# 方式一（推荐，每次 pnpm build 后自动生效）：软链到 ~/.local/bin
ln -sf "$(pwd)/dist/index.js" ~/.local/bin/ra
# 方式二：通过 npm 全局链接
# npm link
```

## 快速开始

```bash
# 1. 环境自检（检查 pi CLI、工作区自动发现、路由模型）
ra doctor

# 2. 查看自动发现的工作区画像（默认扫描 ~/Desktop/ai-tools）
ra workspaces

# 3. 演练路由决策（不实际执行 pi）
ra --dry-run --verbose "帮我修一下登录 token 刷新问题"

# 4. 进入输入/输出分离的并发统一入口（推荐）
ra
# 上方为独立输出区，底部输入栏可随时连续发需求：
# - 不同 Session 真并行后台执行
# - 同 Session 自动 FIFO 排队不冲突
# - 内置 /jobs /show /stream /ls /fix /attach

# 5. 或者双窗口物理分离：左窗运行 ra 发需求，右窗运行独立输出监视器
ra watch

# 6. 命令行辅助查看
ra ls             # 查看活跃 Session 状态卡
ra jobs           # 查看后台任务列表
ra show [j01|s01] # 查看完整回复日志
ra --fix          # 纠偏并重派上一条需求
ra attach [s01]   # 一键接管进入原生 pi 交互 TUI
ra archive s01    # 手动归档会话
```

## 配置说明

运行 `ra init` 生成 `~/.router-agent/config.json`，可自定义 `workspaceRoots`、`pi` 参数与路由阈值。

Router 自身推理引擎默认按以下环境变量自动检测（不硬编码任何密钥）：
1. `ROUTER_LLM_API_KEY` + `ROUTER_LLM_BASE_URL`（OpenAI-compatible）
2. `GEMINI_API_KEY`
3. `OPENAI_API_KEY`
4. `ANTHROPIC_API_KEY`
5. 若均未配置，自动兜底使用本机 `pi --no-session --no-tools` 无状态模式。

## Mac 桌面版（指挥台 + 悬浮快搜条）

项目内置基于 **Electron + React + Tailwind + Motion** 的 macOS 暗色毛玻璃桌面版（位于 `desktop/`），直接复用核心路由引擎与 `~/.router-agent/state.db`，与命令行 `ra` 实时双向同步：

- **指挥台主窗口**：工作区与活跃 Session 呼吸脉冲列表、并发任务总览流、路由决策可视化（Layer 0/2 徽标、置信度进度条、校准公式）、动态工具执行时间线、Markdown 代码高亮阅读、一键纠偏（`/fix`）与一键唤起系统终端接管原生 `pi`。
- **菜单栏常驻 & 全局悬浮快搜条**：默认按 `⌘⇧R` 在任意应用上方呼出 Raycast 风格快捷输入框，高置信度直接派发并自动收起，低置信度原地展开候选卡片确认。

```bash
# 开发模式启动 Mac 桌面端
pnpm desktop:dev

# 类型检查、桌面单元测试与生产构建
pnpm desktop:typecheck
pnpm desktop:test
pnpm desktop:build

# 打包本地 macOS .app 应用（输出至 desktop/dist-mac/）
pnpm desktop:pack
```

## 测试与准确率评测

```bash
pnpm typecheck                  # TypeScript 严格类型检查
pnpm test                       # 单元测试与端到端编排测试
pnpm eval -- --offline          # 离线确定性短路回归
pnpm eval                       # 运行 30 条完整路由准确率评测基准
```
