<p align="center">
  <img src="docs/assets/logo.png" alt="RouterAgent logo" width="108" height="108" />
</p>

<h1 align="center">RouterAgent (<code>ra</code>)</h1>

<p align="center">
  <strong>一个全局命令框，指挥你所有本地仓库的 AI 编程助手。</strong><br />
  按下 <code>⌘⇧R</code> 或敲下 <code>ra</code>，自动识别目标仓库、判断复用还是新开会话，并发驱动 <strong>Claude Code</strong>、<strong>Codex CLI</strong>、<strong>Antigravity CLI</strong> 与 <strong>Pi</strong>。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933.svg?logo=node.js&logoColor=white" alt="Node.js >= 22.13.0" />
  <img src="https://img.shields.io/badge/Agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Pi-7c3aed.svg" alt="Supported Agents" />
  <a href="docs/router-eval-report.md"><img src="https://img.shields.io/badge/评测准确率-97.0%25%20Exact%20Match-10b981.svg" alt="97.0% Exact Match" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <img src="docs/assets/hero-showcase.png" alt="RouterAgent macOS 指挥台与全局悬浮快搜展示" width="100%" />
</p>

同时维护好几个代码仓库，又混用着 **Claude Code**、**Codex CLI**、**Antigravity CLI** 和 **Pi** 时，日常开发很容易变成“终端标签页地狱”：不停 `cd` 切目录、翻找历史会话、看着长对话慢慢上下文腐化、还得切回来盯后台任务跑完没有。

**RouterAgent** 把这一切收拢成一个统一入口。随时按下全局快捷键 `⌘⇧R` 或在终端启动 `ra`，用自然语言直接下达任务：它会自动结合各仓库的技术栈与会话画像做出路由决策，安全地并发派发执行，并在完成时主动提醒你。

---

## 为什么需要 RouterAgent？

| 传统多项目 AI 编程 | 使用 RouterAgent (`ra`) |
| --- | --- |
| 反复 `cd` 切目录、翻找对应终端与历史 Session | **单入口全局直达**：随时按下 `⌘⇧R` 悬浮框或终端敲下 `ra` |
| Claude Code / Codex / Antigravity CLI / Pi 各自为战 | **多引擎统一编排**：原生适配四大 CLI 及自定义命令，支持按仓库单独覆盖 |
| 记不清该继续哪个会话，或不小心把需求发错仓库 | **四层混合智能路由**：`@项目` / `#s01` 显式短路 + Git 画像召回 + LLM 置信度校准与一键 `--fix` 纠偏 |
| 同一个会话聊太久导致上下文腐化、产出变差 | **自动防腐化（`carry_over`）**：超过轮次阈值自动开启干净新会话，并注入前情摘要 |
| 切去干别的事后，不知道后台任务何时完成 | **多通道完成提醒**：应用内 Toast + 菜单栏徽标 + Dock 角标/弹跳 + macOS 系统通知 |
| 多个任务串行干等，或同会话并发写坏状态 | **并发安全调度**：不同会话真正并行执行，同一会话自动 FIFO 排队 |

---

## 四层路由如何工作？

<p align="center">
  <img src="docs/assets/architecture.png" alt="RouterAgent 四层混合路由架构" width="100%" />
</p>

每条自然语言需求都会经过一条“确定性优先、分层校准”的 **四层混合路由管线**：

1. **Layer 0 — 显式短路（`0 ms`）**：识别 `@项目`、`#s01`、`/new` 或明确路径提示，零延迟直接锁定目标，不消耗任何路由 Token。
2. **Layer 0.5 — 可选分级快通道**：按需开启后（如阿里云百炼 `decision-model-preview`），高置信度请求可在数百毫秒内直派，并配有防误派门禁防止相似仓库错单。
3. **Layer 1 — 工作区画像与上下文召回**：自动扫描本地 Git 仓库（技术栈、近期状态、活跃会话），在工作区数量庞大时优先保留被提及目标，避免上下文截断丢单。
4. **Layer 2 / 3 — LLM 决策、置信度校准与纠偏**：结合校准阈值决定自动执行还是弹出 1-click 澄清卡片；一旦发错，通过 `ra --fix` 或界面纠偏即可重派并记录反馈。

---

## 核心特性

- **通用多 Agent 适配**：原生支持 **Claude Code**（`claude`）、**Codex CLI**（`codex`）、**Antigravity CLI**（`agy`）、**Pi CLI**（`pi` JSON-RPC 模式）以及 **自定义 CLI 模板**，并支持按仓库设置 `workspaceOverrides`。
- **macOS 桌面指挥台 + `⌘⇧R` 全局快搜**：
  - **指挥台主窗口（Electron + React）**：实时任务流（Mission Feed）展示分层路由徽章、工作区卡片、工具执行时间线与可视化设置中心。
  - **全局悬浮快搜（`⌘⇧R`）与菜单栏常驻**：在任何界面一键派发任务；遇歧义目标自动弹出候选确认，避免盲派。
  - **原生会话控制台与内嵌 PTY 终端**：内置 `@文件` / `@~/` / `@/` 自动补全与斜杠命令补全，支持直接在界面内通过嵌入式 `xterm` PTY 终端（或 CLI `ra attach`）无缝接管原生 CLI 交互。
- **开箱即用，零配置门槛**：`ra init` 与桌面端设置中心可自动探测本地已安装的 Agent CLI、批量扫描父目录导入 Git 仓库（`ra ws scan`）、一键套用常用路由模型预设（OpenAI / Gemini / Anthropic / Ollama 本地模型 / 阿里云百炼 / 任意兼容接口），并用 `ra doctor --probe` 验证真实连通性。
- **双端统一、本地优先与密钥隔离**：CLI 与桌面端共享同一套路由引擎与 `~/.router-agent/state.db`；所有 API Key 均以 `0600` 权限单独存放在 `~/.router-agent/.env`，绝不写入 `config.json`。

---

## 实测路由准确率（135 条六大场景基准）

我们构建了覆盖 **6 大真实与对抗场景、共 135 条标准化用例** 的评测基准（包含 25 个工作区超限压测、同构 React/Go/Python 项目歧义对抗、中英夹杂报错堆栈、会话生命周期边界、Prompt 注入防御）。完整数据与调优复盘见 [路由器准确性与效率测评报告](docs/router-eval-report.md)。

| 路由配置 | 总体完全命中 (135 条) | Workspace / Session | 误派率 (False Auto) | 打扰率 (False Clarify) | P50 / P95 延迟 |
| --- | :---: | :---: | :---: | :---: | :---: |
| 初始基线 (`pi-cli:qwen3.8-flash`) | 67.4% (91/135) | 71.4% / 41.5% | 16.7% | 6.7% | 7.83s / 23.06s |
| 单模型 (`openai:deepseek-v4.1-flash-1017`, `thinking: off`) | **94.1%** (127/135) | **100%** / **100%** | **3.3%** | 2.9% | **1.17s / 1.61s** |
| 单模型 (`openai:qwen3.8-flash`, `strict-clarify`) | **96.3%** (130/135) | 99.0% / **100%** | 13.3% | **0.0%** | 1.71s / 2.55s |
| **混合分级快通道** (`decision-model` + `deepseek-v4.1-flash`) | **97.0%** (131/135) | **100%** / **100%** | 6.7%* | **1.0%** | **0.38s / 1.82s** |

> \* 在混合分级快通道组中，**通过 Layer 0.5 快通道直派的 60 条用例实现了 60/60 = 100.0% 命中（0 误派）**。本地可随时运行 `pnpm eval -- --offline`（离线确定性回归）或 `pnpm eval` 复现。

---

## 30 秒快速开始

### 环境要求

- **Node.js `>= 22.13.0`**（使用内置 `node:sqlite`）
- **`pnpm`**
- 本地已安装至少一款 AI 编程 CLI：`claude`、`codex`、`agy` 或 `pi`

### 1. 安装与构建

```bash
git clone https://github.com/superyeda/pi-router-agent.git
cd pi-router-agent
pnpm install
pnpm build

# 将 ra 链接到 PATH（推荐，后续 pnpm build 后自动生效）
ln -sf "$(pwd)/dist/index.js" ~/.local/bin/ra
```

### 2. 运行初始化向导

```bash
# 自动探测本地 CLI、选定路由模型预设、验证连通性、批量扫描导入工作区
ra init
```

也可以随时单独扫描或添加工作区：

```bash
ra ws scan ~/Projects
ra ws add ~/Projects/my-api ~/Projects/my-web
```

### 3. 一键环境自检

```bash
ra doctor --probe
```

---

## 两种使用方式

### 方式一：macOS 桌面指挥台

```bash
# 开发热更新模式启动
pnpm desktop:dev

# 或构建本地 macOS .app 应用并打开（使用 pack:mac:dmg 可生成 DMG 安装包）
pnpm desktop:pack
open desktop/dist-mac/mac-arm64/RouterAgent.app
```

首次打开后点击右上角 **「设置」**：
1. 在 **执行 Agent** 页选择默认 CLI（`Claude Code` / `Codex CLI` / `Antigravity CLI` / `Pi` / 自定义），或按仓库单独覆盖。
2. 在 **路由模型 & 密钥** 页选择厂商预设、填入 API Key 并点击「测试连接」。
3. 在 **快捷键 & 工作区** 页配置全局呼出键（默认 `⌘⇧R`）并批量导入本地代码仓库。

### 方式二：命令行并发 REPL（`ra`）

```bash
# 进入输入/输出分离的并发统一入口
ra

# 单次快速派发需求
ra "帮我修一下登录 token 刷新报错"

# 仅演练路由决策与置信度，不实际执行下游 CLI
ra --dry-run --verbose "给订单接口补一下参数校验"

# 显式指定项目或会话
ra "@my-api /new 新增 /healthz 健康检查接口"
ra "#s01 顺便补个单元测试"
```

<details>
<summary><strong>常用 CLI 命令速查</strong>（点击展开）</summary>

| 命令 | 说明 |
| --- | --- |
| `ra` | 启动输入/输出分离的并发 REPL（内置 `/jobs` `/show` `/stream` `/ls` `/ws` `/fix` `/attach`） |
| `ra init [-y]` | 交互式初始化向导（加 `-y` 按自动探测默认值快速初始化） |
| `ra ws scan [父目录] [--all]` | 扫描父目录下 Git/代码项目并批量勾选导入（加 `--all` 全部导入） |
| `ra ws [add \| rm]` | 查看、添加或移除工作区画像（等同 `ra workspaces`） |
| `ra ls [-a]` / `ra jobs` | 查看活跃会话（`-a` 含已归档）与后台派发任务 |
| `ra show [j01\|s01]` | 查看指定任务或会话的完整输出日志（默认最近一条） |
| `ra watch [j01\|s01]` | 独立实时输出监视器，跟踪后台任务日志流 |
| `ra --fix` | 上一条分错目标时，一键纠偏并重新派发 |
| `ra attach [s01]` | 按会话对应的 Agent 切入原生 CLI 交互界面 |
| `ra archive <s01>` | 归档已完成的会话 |
| `ra doctor [--probe]` | 环境自检（支持 `--probe` 真实探测路由模型连通性） |

</details>

---

## 路由模型解析与环境变量

<details>
<summary><strong>自动解析优先级与常用环境变量</strong>（点击展开）</summary>

RouterAgent 按以下优先级自动解析路由 LLM（也可直接在桌面端「设置」或 `ra init` 中指定）：

1. `ROUTER_LLM_API_KEY` + `ROUTER_LLM_BASE_URL`（任意 OpenAI-compatible 接口）
2. `DASHSCOPE_API_KEY`（自动匹配阿里云百炼兼容端点）
3. `GEMINI_API_KEY`（支持 `ROUTER_LLM_BASE_URL` 自定义代理端点）
4. `OPENAI_API_KEY`
5. `ANTHROPIC_API_KEY`（支持 `ROUTER_LLM_BASE_URL` 自定义代理端点）
6. 本机 `~/.pi/agent/` 中已配置的默认 Provider 凭据
7. 当默认引擎为 `pi` 时兜底调用无状态 `pi` CLI；也可将 `routerLlm.provider` 设为 `ollama` 使用本地模型（默认 `http://127.0.0.1:11434/v1`）

常用环境变量覆盖项：
- `ROUTER_AGENT_HOME`：自定义 `config.json`、`.env` 与 `state.db` 目录（默认 `~/.router-agent`）
- `ROUTER_AGENT_TYPE`：临时覆盖默认执行 Agent（`pi` / `claude-code` / `codex` / `antigravity` / `custom`）
- `ROUTER_WORKSPACES`：以 `:` 分隔临时覆盖工作区路径列表
- `ROUTER_LLM_PROVIDER` / `ROUTER_LLM_MODEL` / `ROUTER_LLM_THINKING` / `ROUTER_LLM_BASE_URL`：临时覆盖路由模型配置
- `ROUTER_DECISION_PRE_ROUTER`：设为 `true` 可按需开启 Layer 0.5 分级预路由

</details>

---

## 开发、测试与评测

```bash
# 核心包：构建、类型检查与单元测试
pnpm build && pnpm typecheck && pnpm test

# 桌面端：类型检查、单元测试与生产构建
pnpm desktop:typecheck && pnpm desktop:test && pnpm desktop:build

# 路由准确率评测
pnpm eval -- --offline   # 离线确定性短路回归
pnpm eval                # 完整语义路由评测基准
```

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
