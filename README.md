<p align="center">
  <img src="docs/assets/logo.png" alt="RouterAgent logo" width="108" height="108" />
</p>

<h1 align="center">RouterAgent (<code>ra</code>)</h1>

<p align="center">
  <strong>The Spotlight Command Center for All Your Local AI Coding Agents.</strong><br />
  Hit <code>⌘⇧R</code> or run <code>ra</code> once — automatically route tasks to the right repo, pick or resume the right session, and run <strong>Claude Code</strong>, <strong>Codex CLI</strong>, <strong>Antigravity CLI</strong> &amp; <strong>Pi</strong> in parallel.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933.svg?logo=node.js&logoColor=white" alt="Node.js >= 22.13.0" />
  <img src="https://img.shields.io/badge/Agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Pi-7c3aed.svg" alt="Supported Agents" />
  <a href="docs/router-eval-report.md"><img src="https://img.shields.io/badge/Eval%20Benchmark-97.0%25%20Exact%20Match-10b981.svg" alt="97.0% Exact Match" /></a>
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="docs/assets/hero-showcase.png" alt="RouterAgent macOS Command Center and Quick Launch showcase" width="100%" />
</p>

When you juggle multiple repositories across **Claude Code**, **Codex CLI**, **Antigravity CLI**, and **Pi**, you end up trapped in terminal-tab hell: `cd`-ing between folders, hunting down old session IDs, watching context rot in endless threads, and checking back to see whether a background task finished.

**RouterAgent** replaces that friction with one universal inbox. Speak naturally from the `⌘⇧R` Quick Launch bar or the `ra` concurrent terminal REPL — RouterAgent profiles your local repos, decides whether to **reuse**, **start fresh**, or **clarify**, dispatches safely in parallel, and notifies you the moment a job lands.

---

## Why RouterAgent?

| Daily Multi-Repo AI Coding | With RouterAgent (`ra`) |
| --- | --- |
| Endless `cd`, terminal tabs, and hunting for session history | **One Command Bar**: Press `⌘⇧R` anywhere or type `ra` in your terminal |
| Fragmented workflow across Claude Code, Codex, Antigravity CLI & Pi | **Universal Agent Adapters**: Run any of the 4 CLIs (or custom commands) with per-repo overrides |
| Guessing which thread to continue — or sending prompts to the wrong repo | **4-Layer Hybrid Routing**: `@repo` / `#s01` shortcuts + repo Git/stack profiling + calibrated LLM decision & 1-click `--fix` |
| Long sessions suffer from context rot and degraded code quality | **Auto Anti-Rot (`carry_over`)**: Automatically rotates oversized threads into clean sessions with a structured handoff summary |
| Tabbing back every minute to see if background jobs finished | **Multi-Channel Alerts**: In-app toast + menu bar badge + macOS Dock badge/bounce + native notification |
| Sequential waiting, or concurrent writes corrupting one session | **Concurrency-Safe Scheduler**: True parallelism across sessions, automatic FIFO queueing within the same session |

---

## How It Works

<p align="center">
  <img src="docs/assets/architecture.png" alt="RouterAgent 4-layer routing architecture" width="100%" />
</p>

Every incoming prompt flows through a deterministic-first, calibrated **4-Layer Routing Pipeline**:

1. **Layer 0 — Explicit Short-Circuit (`0 ms`)**: Recognizes `@workspace`, `#sessionId`, `/new`, or explicit path hints immediately without calling any LLM.
2. **Layer 0.5 — Optional Tiered Fast-Path**: When enabled (e.g., Alibaba Cloud Bailian `decision-model-preview`), high-confidence requests bypass the general LLM in milliseconds while strictly guarding against ambiguous false dispatches.
3. **Layer 1 — Workspace Profiling & Context Recall**: Scans local Git repos (tech stack, recent commits, active sessions) and prioritizes mentioned workspaces so large multi-repo setups don't drop targets due to prompt truncation.
4. **Layer 2 / 3 — LLM Decision, Calibration & Self-Correction**: Evaluates confidence against calibrated thresholds; dispatches high-confidence targets automatically, pauses for 1-click clarification on ambiguous requests, and learns from `ra --fix` overrides.

---

## Key Features

- **Universal Multi-Agent Orchestration**: Native adapters for **Claude Code** (`claude`), **Codex CLI** (`codex`), **Antigravity CLI** (`agy`), **Pi CLI** (`pi` via JSON-RPC mode), plus **Custom CLI templates** — configurable globally or per workspace (`workspaceOverrides`).
- **macOS Desktop Command Center + Global `⌘⇧R` Launcher**:
  - **Command Center** (`Electron + React`): Live Mission Feed with layered routing badges, workspace cards, tool execution timeline, and visual Settings.
  - **Quick Launch (`⌘⇧R`) & Menu Bar**: Dispatch a task from any app in seconds; ambiguous prompts pop up an inline clarification overlay before execution.
  - **Native Session Console & Embedded PTY Terminal**: Interactive session view with `@file` / `@~/` / `@/` autocomplete, slash command completion, and an embedded `xterm` PTY terminal (or `ra attach`) to drop straight into the native CLI whenever you want hands-on control.
- **Zero-Friction Setup (`ra init` & Visual Settings)**: Auto-detects installed Agent CLIs, batch-scans parent directories for Git repos (`ra ws scan`), offers one-click LLM presets (OpenAI, Gemini, Anthropic, Ollama local models, Bailian, or any OpenAI-compatible endpoint), and verifies live connectivity with `ra doctor --probe`.
- **Dual-Surface Real-Time Sync**: CLI (`ra`) and Desktop share the exact same routing engine and local SQLite store (`~/.router-agent/state.db`), keeping jobs, sessions, and logs synchronized.
- **Local-First & Security-First**: API keys are stored exclusively in `~/.router-agent/.env` with `0600` permissions — never written into `config.json`.

---

## Proven Routing Accuracy

We benchmarked RouterAgent across **135 standardized test cases spanning 6 adversarial & daily scenarios** (including 25-workspace overflow stress tests, same-stack React/Go/Python disambiguation, bilingual code-switching with stack traces, session lifecycle boundaries, and prompt injection defense). See the full [Router Eval Report (zh-CN)](docs/router-eval-report.md).

| Routing Configuration | Exact Match (135 cases) | Workspace / Session | False Auto | False Clarify | P50 / P95 Latency |
| --- | :---: | :---: | :---: | :---: | :---: |
| Baseline (`pi-cli:qwen3.8-flash`) | 67.4% (91/135) | 71.4% / 41.5% | 16.7% | 6.7% | 7.83s / 23.06s |
| Single Model (`openai:deepseek-v4.1-flash-1017`, `thinking: off`) | **94.1%** (127/135) | **100%** / **100%** | **3.3%** | 2.9% | **1.17s / 1.61s** |
| Single Model (`openai:qwen3.8-flash`, `strict-clarify`) | **96.3%** (130/135) | 99.0% / **100%** | 13.3% | **0.0%** | 1.71s / 2.55s |
| **Hybrid Tiered Fast-Path** (`decision-model` + `deepseek-v4.1-flash`) | **97.0%** (131/135) | **100%** / **100%** | 6.7%* | **1.0%** | **0.38s / 1.82s** |

> \* In the Hybrid Tiered Fast-Path run, **60/60 (100.0%)** of requests cleared by the Layer 0.5 fast-path were exact hits (**0 false dispatches**). Reproduce locally anytime with `pnpm eval -- --offline` (deterministic Layer 0) or `pnpm eval`.

---

## Quick Start

### Prerequisites

- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite`)
- **`pnpm`**
- At least one supported AI coding CLI installed locally: `claude`, `codex`, `agy`, or `pi`

### 1. Install & Build

```bash
git clone https://github.com/superyeda/pi-router-agent.git
cd pi-router-agent
pnpm install
pnpm build

# Link `ra` into your PATH (updates automatically after future `pnpm build` runs)
ln -sf "$(pwd)/dist/index.js" ~/.local/bin/ra
```

### 2. Run the Interactive Setup Wizard

```bash
# Auto-detect local CLIs, pick a router LLM preset, test connectivity, and import repos
ra init
```

Or add / batch-scan repositories directly:

```bash
ra ws scan ~/Projects
ra ws add ~/Projects/my-api ~/Projects/my-web
```

### 3. Verify Your Environment

```bash
ra doctor --probe
```

---

## Two Ways to Work

### Option 1: macOS Desktop Command Center

```bash
# Run in development mode with hot reload
pnpm desktop:dev

# Or build & launch the local macOS .app bundle (use pack:mac:dmg for a .dmg installer)
pnpm desktop:pack
open desktop/dist-mac/mac-arm64/RouterAgent.app
```

Open **Settings** in the top-right corner on first launch to:
1. Pick your default **Execution Agent** (`Claude Code`, `Codex CLI`, `Antigravity CLI`, `Pi`, or `Custom`) and optional per-repo overrides.
2. Select a **Router LLM** preset, paste your API key, and click **Test Connection**.
3. Configure your global **Quick Launch shortcut** (default `⌘⇧R`) and batch-import local Git repos.

### Option 2: Concurrent Terminal REPL (`ra`)

```bash
# Launch the split input/output concurrent REPL
ra

# One-shot dispatch
ra "Fix the login token refresh error"

# Preview routing decision & confidence breakdown without executing
ra --dry-run --verbose "Add validation to the order API"

# Explicit workspace or session targeting
ra "@my-api /new Add a /healthz endpoint"
ra "#s01 Add unit tests for the new handler"
```

<details>
<summary><strong>CLI Command Reference</strong> (click to expand)</summary>

| Command | Description |
| --- | --- |
| `ra` | Start the concurrent split-pane REPL (built-in `/jobs`, `/show`, `/stream`, `/ls`, `/ws`, `/fix`, `/attach`) |
| `ra init [-y]` | Interactive onboarding wizard (`-y` applies auto-detected defaults non-interactively) |
| `ra ws scan [dir] [--all]` | Scan a parent directory for Git/code projects and batch-import workspaces |
| `ra ws [add \| rm]` | List, add, or remove registered workspace profiles (`ra workspaces`) |
| `ra ls [-a]` / `ra jobs` | List active (or archived with `-a`) sessions and recent background jobs |
| `ra show [j01\|s01]` | Print the full output log for a job or session (defaults to latest) |
| `ra watch [j01\|s01]` | Live tailing monitor for all background jobs or a specific target |
| `ra --fix` | Re-route and re-dispatch the last prompt if it landed in the wrong target |
| `ra attach [s01]` | Drop straight into the underlying native CLI interactive session |
| `ra archive <s01>` | Archive a finished session |
| `ra doctor [--probe]` | Check CLI availability, workspace profiles, DB locks, and live LLM connectivity |

</details>

---

## Router LLM & Environment Variables

<details>
<summary><strong>Auto-resolution priority & environment variables</strong> (click to expand)</summary>

RouterAgent resolves your routing LLM in the following order (or via Desktop Settings / `ra init`):

1. `ROUTER_LLM_API_KEY` + `ROUTER_LLM_BASE_URL` (any OpenAI-compatible endpoint)
2. `DASHSCOPE_API_KEY` (Alibaba Cloud Bailian compatible endpoint)
3. `GEMINI_API_KEY` (supports `ROUTER_LLM_BASE_URL` proxy override)
4. `OPENAI_API_KEY`
5. `ANTHROPIC_API_KEY` (supports `ROUTER_LLM_BASE_URL` proxy override)
6. Existing default provider credentials under `~/.pi/agent/`
7. Stateless `pi` CLI fallback when `pi` is the default engine, or local **Ollama** (`provider: "ollama"`, default `http://127.0.0.1:11434/v1`)

Useful environment overrides:
- `ROUTER_AGENT_HOME`: Custom directory for `config.json`, `.env`, and `state.db` (default `~/.router-agent`)
- `ROUTER_AGENT_TYPE`: Override default execution agent (`pi` / `claude-code` / `codex` / `antigravity` / `custom`)
- `ROUTER_WORKSPACES`: Colon-separated (`:`) workspace path override list
- `ROUTER_LLM_PROVIDER` / `ROUTER_LLM_MODEL` / `ROUTER_LLM_THINKING` / `ROUTER_LLM_BASE_URL`: Override router LLM configuration
- `ROUTER_DECISION_PRE_ROUTER`: Set to `true` to enable Layer 0.5 fast-path pre-routing

</details>

---

## Development & Testing

```bash
# Core package: build, typecheck, and unit tests
pnpm build && pnpm typecheck && pnpm test

# Desktop app: typecheck, unit tests, and production build
pnpm desktop:typecheck && pnpm desktop:test && pnpm desktop:build

# Routing accuracy benchmarks
pnpm eval -- --offline   # Offline deterministic Layer 0 regression
pnpm eval                # Full semantic routing benchmark
```

---

## License

Released under the [MIT License](LICENSE).
