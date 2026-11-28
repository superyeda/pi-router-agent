<p align="center">
  <img src="docs/assets/logo.png" alt="pi-router-agent logo" width="112" height="112" />
</p>

<h1 align="center">pi-router-agent (<code>ra</code>)</h1>

<p align="center">
  <strong>一个入口，指挥所有本地代码仓库的 AI 编程会话。</strong><br />
  Lightweight single-inbox, multi-workspace <strong>Router Agent</strong> for <code>pi</code> CLI — with a concurrent terminal REPL and a native macOS desktop command center.
</p>

<p align="center">
  <img src="docs/assets/hero-showcase.png" alt="pi-router-agent macOS Command Center and Quick Launch showcase" width="100%" />
</p>

同时维护多个项目时，你不需要再反复 `cd` 切目录、翻找历史会话、或手动管理多个终端窗口。按下 `⌘⇧R` 或敲下 `ra`，直接说自然语言需求：它会自动识别目标项目、决定复用还是新建会话、后台并行执行，并在任务完成时主动提醒你。

---

## 它解决什么问题？

| 传统多项目 AI 编程 | 使用 `pi-router-agent` |
| --- | --- |
| 每次都要切目录、找对应终端和历史 Session | **单入口派发**：全局悬浮框 `⌘⇧R` 或命令行 `ra` 直接提需求 |
| 记不清该继续哪个对话，或不小心把需求发错仓库 | **四层混合高准路由**：按需自选工作区并自动提取 Git/技术栈画像，支持决策模型快通道 + LLM 语义终审，高置信直发，低置信弹窗 1-click 确认，发错一键 `--fix` 纠偏 |
| 同一个长会话聊太久导致上下文腐化、效果下降 | **自动防腐化**：超过轮次阈值自动 `carry_over`，新开干净会话并注入前情摘要 |
| 切去干别的事后，不知道后台任务什么时候跑完 | **多通道完成提醒**：主窗口 Toast + 菜单栏徽标 + Dock 角标/弹跳 + macOS 系统通知，点击直达会话 |
| 多个任务串行干等，或同一会话并发写坏状态 | **并发安全调度**：不同会话真并行执行，同一会话自动 FIFO 排队 |

---

## 核心特性

- **双端统一，实时同步**：提供命令行 `ra` 与 macOS 暗色毛玻璃桌面版（Electron + React），共享同一套路由引擎与 `~/.router-agent/state.db`，两边操作实时同步。
- **四层混合路由 + 显式快捷语法**：
  - **Layer 0（确定性短路）**：支持 `@项目名` 指定仓库、`/` 或 `#` 选择活跃会话（`#s01`）或强制新建（`/new` / `#new`），桌面端与快捷框均提供下拉补全和 `@项目` 联动筛选。
  - **Layer 0.5（决策模型预路由，默认开启）**：可选启用 `decision-model-preview` 作为轻量预路由；满足高置信度、高 Margin 与唯一锚点双护栏时直发快通道，其余请求输出 Top-K 候选置顶回退终审（异常自动静默降级）。
  - **Layer 1（自选工作区画像 + 活跃会话卡）**：仅针对用户手动选择的目录自动提取项目元信息、技术栈、Git 分支、近期提交与变更路径，优先保留正文中提及及预路由命中的工作区与活跃 Session 状态卡。
  - **Layer 2（语义决策 + 校准）**：默认关闭思考链（`thinking: "off"`）直连 HTTP 模型，结合结构化 Rubric、Top-2 竞争差（Margin）与代码侧确定性校准输出决策；高置信直接后台派发，低置信自动展开候选确认。
- **Router 监控指标**：桌面端内置紧凑可展开的 Router 监控栏，分别统计「路由决策」与「会话摘要」的调用次数、失败数、输入/输出/总 Token 及总耗时/平均耗时/最近单次指标（不含下游任务执行）。
- **无痛接管原生 `pi`**：后台任务跑完或需要深度交互时，执行 `ra attach` 或在桌面端一键唤起终端无缝切入原生 `pi` TUI。

### 工作原理

<p align="center">
  <img src="docs/assets/architecture.png" alt="pi-router-agent single-inbox multi-workspace routing architecture" width="100%" />
</p>

```mermaid
flowchart LR
  Input["需求入口: ⌘⇧R 快捷窗 / 桌面指挥台 / ra CLI"] --> L0{"Layer 0\n显式 @项目 / #会话 / /new"}
  L0 -->|命中| Exec["并发调度器 JobManager"]
  L0 -->|自然语言| L05{"Layer 0.5\n决策模型预路由 (默认开启)"}
  L05 -->|快通道护栏命中| Exec
  L05 -->|Top-K 置顶回退 / 降级| L2["Layer 1+2\n自选工作区画像 + 活跃会话卡 + 置信度校准"]
  L2 -->|高置信| Exec
  L2 -->|低置信| Clarify["1-click 候选确认"] --> Exec
  Exec --> Pi["多工作区并发执行 pi CLI"]
  Pi --> Notify["流式输出 + 会话摘要更新 + 多通道完成提醒"]
```

---

## 30 秒快速开始

### 环境要求

- **Node.js `>= 24.0.0`**（使用内置 `node:sqlite`）
- **`pnpm`**
- 本地已安装并可用的 **`pi` CLI**

### 1. 克隆并安装

```bash
git clone https://github.com/superyeda/pi-router-agent.git
cd pi-router-agent
pnpm install
pnpm build

# 将 ra 命令链接到 PATH（推荐，后续 pnpm build 后自动生效）
ln -sf "$(pwd)/dist/index.js" ~/.local/bin/ra
```

### 2. 添加你的工作区目录

不会自动扫描磁盘根目录，所有工作区均由你主动选择添加（添加后仍会自动提取技术栈、README 与 Git 画像）：

```bash
# 命令行添加工作区（支持多个路径；不传路径则添加当前工作目录）
ra ws add ~/Projects/my-api ~/Projects/my-web

# 或直接打开桌面端，点击左侧「+」或「工作区画像 → 添加工作区」选择文件夹
```

如需手动编辑 `~/.router-agent/config.json`，结构如下（也可先运行 `ra init` 初始化默认配置）：

```json
{
  "workspaces": [
    "/Users/you/Projects/my-api",
    "/Users/you/Projects/my-web"
  ],
  "routerLlm": {
    "provider": "auto"
  }
}
```

### 3. 一键自检

```bash
ra doctor
```

确认 `pi CLI`、混合路由模型与已添加的 `工作区` 均正常后即可开用。

---

## 两种使用方式

### 方式一：macOS 桌面端（推荐）

桌面端提供 **指挥台主窗口** + **菜单栏常驻** + **全局悬浮快搜条（默认 `⌘⇧R`）**：

```bash
# 打包本地 macOS 应用并直接打开（自动完成本地 ad-hoc 签名）
pnpm desktop:pack
open desktop/dist-mac/mac-arm64/Router-Agent.app

# 或以开发热更新模式启动
pnpm desktop:dev
```

日常使用姿势：
1. 点击侧边栏 `+`、菜单栏「添加工作区…」或「工作区画像 → 添加工作区」原生多选本地项目目录（工作区卡片支持行内确认移除）。
2. 在任意界面按 **`⌘⇧R`** 呼出快捷输入框。
3. 直接输入自然语言需求，或输入 `@` 选项目、输入 `/` 或 `#` 选活跃会话 / `/new` 新建会话（`↑↓` 导航、`Enter`/`Tab` 选中）。
4. 回车派发后自动收起；后台任务完成时通过 **Toast / 菜单栏 `✓` / Dock 角标与弹跳 / 系统通知** 提醒，点击直达会话查看工具时间线与 Markdown 回复。
5. 需要深度交互时，点「终端接管」直接切入原生 `pi` TUI。

> 若未看到 macOS 系统横幅，请检查「系统设置 → 通知 → Router-Agent」及是否开启专注模式。

### 方式二：命令行 CLI（`ra`）

```bash
# 进入输入/输出分离的并发统一入口（推荐）
ra

# 单次快速派发需求
ra "帮我修一下登录 token 刷新报错"

# 先演练路由决策，不实际执行 pi
ra --dry-run --verbose "给订单接口补一下参数校验"

# 显式指定项目或会话
ra "@my-api /new 新增健康检查接口"
ra "#s01 顺便补个单元测试"
```

常用命令速查：

| 命令 | 说明 |
| --- | --- |
| `ra` | 启动输入/输出分离的并发 REPL（内置 `/jobs` `/show` `/stream` `/ls` `/ws` `/fix` `/attach`，支持 `/ws add` 与 `/ws rm`） |
| `ra watch [j01\|s01]` | 独立实时输出监视器，适合双分屏追踪后台任务日志 |
| `ra workspaces` (`ra ws`) | 查看已选工作区画像（加 `-r` 强制刷新；支持 `ra ws add [目录...]` 与 `ra ws rm <id\|路径>`） |
| `ra ls` | 查看活跃 Session 状态卡（加 `-a` 含已归档） |
| `ra jobs` | 查看后台派发任务列表与状态 |
| `ra show [j01\|s01]` | 查看指定任务或会话的完整输出日志 |
| `ra --fix` | 上一条分错时，一键纠偏并重新派发 |
| `ra attach [s01]` | 无缝接管进入原生 `pi` 交互 TUI |
| `ra archive <s01>` | 手动归档不再使用的会话 |
| `ra doctor` | 环境自检（检查 `pi`、配置、数据库与残留锁） |

---

## 路由模型配置

默认已启用测评验证的最优路由策略：
- **默认关闭思考链**（`routerLlm.thinking: "off"`）以消除慢速推理延迟；
- **默认开启 Layer 0.5 混合预路由**（`decisionPreRouter.enabled: true`，`decision-model-preview` + 双重快通道护栏，异常时自动静默降级）；
- **阿里云百炼端点默认直连 `deepseek-v4.1-flash-1017`**（在百炼 `aliyuncs.com` 或 `DASHSCOPE_API_KEY` 环境下生效，亦可自动读取本机 `~/.pi/agent/` 的 `aliyun` 凭据，**绝不硬编码密钥**）。

Router 自身推理引擎默认按以下优先级自动检测环境变量：

1. `ROUTER_LLM_API_KEY` / `DASHSCOPE_API_KEY` + `ROUTER_LLM_BASE_URL`（任意 OpenAI-compatible 接口）
2. `GEMINI_API_KEY`
3. `OPENAI_API_KEY`
4. `ANTHROPIC_API_KEY`
5. 本机 `~/.pi/agent/` 中的 `aliyun` 凭据（直连 HTTP）
6. 若以上均未配置，自动兜底调用本机无状态 `pi --mode json --no-session --no-tools`（也可在 `~/.router-agent/config.json` 中通过 `routerLlm.provider` 与 `routerLlm.model` 显式指定）。

其他常用环境变量：
- `ROUTER_AGENT_HOME`：自定义配置与状态库目录（默认 `~/.router-agent`）
- `ROUTER_WORKSPACES`：以 `:` 分隔临时覆盖已配置的工作区路径列表
- `ROUTER_LLM_PROVIDER` / `ROUTER_LLM_MODEL` / `ROUTER_LLM_THINKING` / `ROUTER_LLM_BASE_URL`：临时覆盖路由模型设置
- `ROUTER_DECISION_PRE_ROUTER`：设为 `false` 可临时关闭 Layer 0.5 决策预路由

---

## 开发、测试与评测

```bash
# 核心包：类型检查 & 单元测试
pnpm typecheck
pnpm test

# 桌面端：类型检查、单元测试 & 生产构建
pnpm desktop:typecheck
pnpm desktop:test
pnpm desktop:build

# 路由准确率评测
pnpm eval -- --offline   # 离线确定性短路回归
pnpm eval                # 运行 30 条完整语义路由评测基准
```

---

## 相关关键词

`pi-coding-agent` · `pi-cli` · `router-agent` · `ai-coding-agent` · `multi-workspace` · `multi-repo` · `agent-orchestration` · `session-manager` · `macos-desktop-app` · `developer-tools`
