<p align="center">
  <img src="docs/assets/logo.png" alt="pi-router-agent logo" width="112" height="112" />
</p>

<h1 align="center">pi-router-agent (<code>ra</code>)</h1>

<p align="center">
  <strong>一个入口，指挥所有本地代码仓库的 AI 编程会话。</strong><br />
  Universal single-inbox, multi-workspace <strong>Router Agent</strong> for Claude Code, Codex CLI, Gemini CLI &amp; <code>pi</code> — with a concurrent terminal REPL and a desktop command center.
</p>

<p align="center">
  <img src="docs/assets/hero-showcase.png" alt="pi-router-agent macOS Command Center and Quick Launch showcase" width="100%" />
</p>

同时维护多个项目时，你不需要再反复 `cd` 切目录、翻找历史会话、或手动管理多个终端窗口。按下 `⌘⇧R`（或自定义快捷键）或敲下 `ra`，直接说自然语言需求：它会自动识别目标项目、决定复用还是新建会话、后台并行执行，并在任务完成时主动提醒你。

---

## 它解决什么问题？

| 传统多项目 AI 编程 | 使用 `pi-router-agent` |
| --- | --- |
| 每次都要切目录、找对应终端和历史 Session | **单入口派发**：全局悬浮框 `⌘⇧R` 或命令行 `ra` 直接提需求 |
| 工具碎片化（Claude Code / Codex / Gemini CLI / Pi 各自为战） | **多引擎通用适配**：原生支持 Claude Code、Codex CLI、Gemini CLI、Pi 及自定义 CLI，并支持按仓库单独覆盖 |
| 记不清该继续哪个对话，或不小心把需求发错仓库 | **混合智能路由**：支持 `@项目` / `#会话` 显式短路 + 工作区 Git/技术栈画像 + LLM 语义决策与 1-click 确认，发错一键 `--fix` 纠偏 |
| 同一个长会话聊太久导致上下文腐化、效果下降 | **自动防腐化**：超过轮次阈值自动 `carry_over`，新开干净会话并注入前情摘要 |
| 切去干别的事后，不知道后台任务什么时候跑完 | **多通道完成提醒**：主窗口 Toast + 菜单栏徽标 + Dock 角标/弹跳 + 系统通知，点击直达会话 |
| 多个任务串行干等，或同一会话并发写坏状态 | **并发安全调度**：不同会话真并行执行，同一会话自动 FIFO 排队 |

---

## 核心特性

- **开箱即用、零配置门槛**：
  - 提供交互式命令行向导 `ra init` 与桌面端可视化 **设置中心**：自动探测本机已安装的 Coding Agent CLI、一键套用常用 LLM 预设（OpenAI / Gemini / Anthropic / DeepSeek / Ollama 本地模型 / 阿里云百炼 / 自定义兼容接口）、支持父目录批量扫描导入 Git 仓库、实时测试模型连通性。
  - 所有 API 密钥均以 `0600` 权限单独保存在 `~/.router-agent/.env` 中，绝不写入 `config.json`；桌面端启动时自动继承登录 Shell 的 `PATH` 与密钥环境变量，修改设置后热重载即时生效。
- **双端统一，实时同步**：提供命令行 `ra` 与桌面端（Electron + React），共享同一套路由引擎与 `~/.router-agent/state.db`，两边操作实时同步。
- **多 Agent 适配 & 无痛接管**：支持 **Claude Code**、**Codex CLI**、**Gemini CLI**、**Pi CLI** 与自定义模板命令；随时执行 `ra attach` 或在桌面端点击「终端接管」直接切入对应 CLI 的原生交互界面。
- **可选 Layer 0.5 混合预路由**：默认关闭以保持通用纯粹；若接入阿里云百炼 SystemOne，可在设置或配置中按需开启作为高置信快通道。

---

## 30 秒快速开始

### 环境要求

- **Node.js `>= 22.13.0`**（使用内置 `node:sqlite`）
- **`pnpm`**（源码开发时需要）
- 本地已安装任意一款 AI 编程 CLI：**Claude Code (`claude`)**、**Codex (`codex`)**、**Gemini CLI (`gemini`)** 或 **`pi`**

### 1. 安装

```bash
# 从源码安装构建
git clone https://github.com/superyeda/pi-router-agent.git
cd pi-router-agent
pnpm install
pnpm build

# 将 ra 命令链接到 PATH（推荐，后续 pnpm build 后自动生效）
ln -sf "$(pwd)/dist/index.js" ~/.local/bin/ra
```

### 2. 运行交互式配置向导

```bash
# 一站式配置：自动探测本地 CLI、选定路由模型预设、验证连通性、批量扫描导入工作区
ra init
```

如果你只想单独批量扫描导入工作区：

```bash
# 扫描指定父目录下的所有 Git / 代码项目并勾选导入
ra ws scan ~/Projects

# 或直接添加单个/多个目录
ra ws add ~/Projects/my-api ~/Projects/my-web
```

### 3. 一键自检（含真连通性探测）

```bash
ra doctor --probe
```

---

## 两种使用方式

### 方式一：桌面指挥台（macOS / 跨平台）

桌面端提供 **指挥台主窗口** + **菜单栏常驻** + **全局悬浮快搜条（默认 `⌘⇧R`）** + **可视化设置中心**：

```bash
# 以开发热更新模式启动
pnpm desktop:dev

# 或打包本地 macOS 应用并打开（支持 pack:mac:dmg 生成 DMG）
pnpm desktop:pack
open desktop/dist-mac/mac-arm64/RouterAgent.app
```

首次打开后点击右上角 **「设置」**：
1. 在 **执行 Agent** 页选择默认 CLI（Claude Code / Codex / Gemini CLI / Pi / 自定义）。
2. 在 **路由模型 & 密钥** 页选择厂商预设、粘贴 API Key 并点击「测试路由模型连接」。
3. 在 **快捷键 & 批量扫描** 页选择你的代码根目录，一次勾选导入全部项目。

### 方式二：命令行 CLI（`ra`）

```bash
# 进入输入/输出分离的并发统一入口（推荐）
ra

# 单次快速派发需求
ra "帮我修一下登录 token 刷新报错"

# 先演练路由决策，不实际执行下游 CLI
ra --dry-run --verbose "给订单接口补一下参数校验"

# 显式指定项目或会话
ra "@my-api /new 新增健康检查接口"
ra "#s01 顺便补个单元测试"
```

常用命令速查：

| 命令 | 说明 |
| --- | --- |
| `ra` | 启动输入/输出分离的并发 REPL（内置 `/jobs` `/show` `/stream` `/ls` `/ws` `/fix` `/attach`） |
| `ra init` | 交互式初始化向导（加 `-y` 跳过交互按默认值初始化） |
| `ra ws scan [父目录]` | 扫描父目录下项目并批量勾选导入（加 `--all` 全部导入） |
| `ra workspaces` (`ra ws`) | 查看已选工作区画像（支持 `ra ws add` 与 `ra ws rm`） |
| `ra ls` / `ra jobs` / `ra show` | 查看活跃会话、后台任务与完整输出日志 |
| `ra watch [j01\|s01]` | 独立实时输出监视器 |
| `ra --fix` | 上一条分错时，一键纠偏并重新派发 |
| `ra attach [s01]` | 按会话对应的 Agent 切入原生交互界面 |
| `ra doctor [--probe]` | 环境自检（支持 `--probe` 真实探测路由模型连通性） |

---

## 路由模型与环境变量

Router 按以下优先级自动解析路由 LLM（也可在桌面端「设置」或 `ra init` 中指定）：

1. `ROUTER_LLM_API_KEY` + `ROUTER_LLM_BASE_URL`（任意 OpenAI-compatible 接口）
2. `DASHSCOPE_API_KEY`（自动匹配阿里云百炼兼容端点）
3. `GEMINI_API_KEY`（支持 `ROUTER_LLM_BASE_URL` 自定义代理端点）
4. `OPENAI_API_KEY`
5. `ANTHROPIC_API_KEY`（支持 `ROUTER_LLM_BASE_URL` 自定义代理端点）
6. 本机 `~/.pi/agent/` 中已配置的任意默认 Provider 凭据
7. 若未配置 API Key 且默认引擎为 `pi`，自动兜底调用无状态 `pi` CLI；也可将 `routerLlm.provider` 设为 `ollama` 使用本地模型（默认 `http://127.0.0.1:11434/v1`）。

常用环境变量：
- `ROUTER_AGENT_HOME`：自定义配置、`.env` 与状态库目录（默认 `~/.router-agent`）
- `ROUTER_AGENT_TYPE`：临时覆盖默认执行 Agent（`pi` / `claude-code` / `codex` / `gemini-cli` / `custom`）
- `ROUTER_WORKSPACES`：以 `:` 分隔临时覆盖工作区路径列表
- `ROUTER_LLM_PROVIDER` / `ROUTER_LLM_MODEL` / `ROUTER_LLM_THINKING` / `ROUTER_LLM_BASE_URL`：临时覆盖路由模型设置
- `ROUTER_DECISION_PRE_ROUTER`：设为 `true` 可按需开启 Layer 0.5 决策预路由

---

## 开发、测试与评测

```bash
# 核心包：构建、类型检查 & 单元测试
pnpm build && pnpm typecheck && pnpm test

# 桌面端：类型检查、单元测试 & 生产构建
pnpm desktop:typecheck && pnpm desktop:test && pnpm desktop:build

# 路由准确率评测
pnpm eval -- --offline   # 离线确定性短路回归
pnpm eval                # 运行完整语义路由评测基准
```
