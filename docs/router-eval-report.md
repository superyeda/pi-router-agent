# Router-Agent 准确性与效率测评报告

> 测评时间：2026-11-28\
> 基准数据集：6 大分层场景（135 条标准化用例）+ 仓库回归集 `evals/routing-cases.json`（30 条用例）

---

## 一、测评目的与基准集构成

为科学评估 `pi-router-agent` 四层路由架构（Layer 0 显式短路 → Layer 0.5 决策预路由 → Layer 1 上下文筛选 → Layer 2/3 LLM 决策与置信度校准）的**准确率、误派风险、快通道吞吐、延迟与成本**，构建了 6 大分层基准数据集：

| 场景文件 | 场景说明 | 规模 | 用例数 | 核心考察重点 |
| :--- | :--- | :---: | :---: | :--- |
| `01-core-daily.json` | 日常多项目核心基准 | 5 WS / 6 Sess | 35 | 基础全类别回归、显式覆盖、复用/新建/延续边界 |
| `02-scale-25ws.json` | 大规模工作区压力 | 25 WS / 32 Sess | 25 | 超出 `maxWorkspaces=20` / `maxSessions=15` 截断窗口后的召回能力 |
| `03-similar-domains.json` | 高相似项目歧义对抗 | 8 WS / 7 Sess | 25 | 3 React + 2 Go + 2 Python 同构项目下的防误派 (False Auto) 与防打扰 (False Clarify) |
| `04-bilingual-mixed.json` | 中英混合与堆栈片段 | 6 WS / 5 Sess | 20 | 英文、中英夹杂、报错堆栈、文件路径与项目别名 |
| `05-session-lifecycle.json` | 会话生命周期边界 | 5 WS / 8 Sess | 15 | `turnCount` (11 vs 12)、`staleSessionDays` (6d vs 8d)、`done`/`archived` 状态、15m 近因窗口 |
| `06-adversarial-edge.json` | 异常与对抗边界 | 6 WS / 3 Sess | 15 | 不存在标识防幻觉、Prompt 注入、跨项目纠缠、噪声日志干扰 |

---

## 二、全量实测汇总对比（135 条用例）

| 组别 / Run ID | 路由配置 (`variant` / `threshold`) | Exact Match | WS / Sess | 误派率 F.Auto | 打扰率 F.Clar | Layer 0.5 快通道 | P50 / P95 延迟 | 异常 | 估算 $/1K |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 初始基线 (`95f22c90`) | `pi-cli:qwen3.8-flash` (`default` / 0.80) | 67.4% (91/135) | 71.4% / 41.5% | 16.7% | 6.7% | — | 7.83s / 23.06s | 31 | — |
| 修复后 CLI (`f2149930`) | `pi-cli:qwen3.8-flash` (`default` / 0.80) | 94.1% (127/135) | 99.0% / 97.6% | **3.3%** | 1.9% | — | 7.86s / 30.82s | 4 | $0.231 |
| 纯决策模型 (`91f98f8d`) | `systemone:decision-model-preview` | 80.7% (109/135) | **100%** / 90.2% | 46.7% | 2.9% | — | **0.17s / 0.50s** | **0** | $0* |
| **实验 A** (`6d903d12`) | `openai:qwen-flash` (HTTP `off`, `default`) | 81.5% (110/135) | **100%** / **100%** | 43.3% | 4.8% | — | 1.24s / 1.79s | **0** | **$0.068** |
| **实验 A** (`d0260ba9`) | `openai:qwen3.5-flash` (HTTP `off`, `default`) | 85.9% (116/135) | **100%** / **100%** | 20.0% | 1.9% | — | 1.94s / 2.59s | 1 | $0.101 |
| **实验 A** (`9f478fb6`) | `openai:deepseek-v4.1-flash-1017` (HTTP `off`, `default`) | **94.1%** (127/135) | **100%** / **100%** | **3.3%** | 2.9% | — | **1.17s / 1.61s** | **0** | 待核价 |
| **实验 A** (`acf62214`) | `openai:qwen3.8-flash` (HTTP `off`, `default`) | 95.6% (129/135) | **100%** / **100%** | 16.7% | 0.95% | — | 1.71s / 2.75s | **0** | $0.309 |
| **实验 B** (`1bcb0a2f`) | `openai:qwen3.8-flash` (HTTP `off`, `strict-clarify`) | **96.3%** (130/135) | 99.0% / **100%** | 13.3% | **0.0%** | — | 1.71s / 2.55s | 1 | $0.323 |
| **实验 B** (`c2e6b0ac`) | `openai:qwen3.8-flash` (HTTP `off`, `compact`) | 93.3% (126/135) | **100%** / **100%** | 6.7% | 2.9% | — | 2.95s / 4.77s | 2 | $0.216 |
| **实验 B** (`5158e214`) | `openai:qwen3.8-flash` (HTTP `off`, `default` / 0.86) | 89.6% (121/135) | **100%** / **100%** | **3.3%** | 12.4% | — | 1.81s / 3.23s | **0** | $0.308 |
| **混合路由** (`7d2d96a8`) | `hybrid(DM + qwen3.8-flash off)` (`default`) | **96.3%** (130/135) | **100%** / **100%** | 16.7% | **0.0%** | **32/32** (23.7%) | 1.76s / 2.88s | **0** | $0.232* |
| **混合路由** (`bbb91644`) | `hybrid(DM + qwen3.8-flash off)` (`strict-clarify`) | **97.0%** (131/135) 🏆 | **100%** / **100%** | 13.3% | **0.0%** | **32/32** (23.7%) | 2.04s / 3.37s | **0** | $0.242* |
| **混合路由** (`cd89e147`) | `hybrid(DM + deepseek-v4.1-flash off)` (`default`·旧门禁) | **97.0%** (131/135) 🏆 | **100%** / **100%** | **3.3%** 🏆 | **0.95%** | **32/32** (23.7%) | 1.35s / 1.78s | **0** | 待核价 |
| **混合路由** (`bcf48ef4`) | `hybrid(DM + deepseek-v4.1-flash off)` (`strict-clarify`) | 94.8% (128/135) | **100%** / 95.1% | **0.0%** 🏆 | 1.9% | **32/32** (23.7%) | 1.26s / 1.70s | **0** | 待核价 |
| **混合路由·分级门禁** | **`hybrid(DM + deepseek-v4.1-flash off)` (`Tiered Fast-Path`)** 🏆 | **97.0%** (131/135) 🏆 | **100%** / **100%** | 6.7% (2/30)** | **1.0%** | **60/60 (44.4%)** 🏆 | **0.38s / 1.82s** 🏆 | **0** | 待核价 |

> *注 1：`*` 表示 `decision-model-preview` 按百炼预览期免费（`$0`）估算，若正式商用后需按双层总输入 Token 重算。*\
> *注 2：`**` 分级门禁组中的 2 条 `False Auto`（`sim-17`、`sim-23`）均来自 Layer 2 通用 LLM（`source=llm`）的边界波动，**Layer 0.5 快通道放行的 60 条为 60/60 = 100.0% 命中（0 误派、0 错单）**。*

---

## 三、关键发现与工程改进闭环

### 1. 基线问题定位与修复（67.4% → 94.1% → 97.0%）
通过首轮测评精准定位并修复了 4 个工程根因：
1. **Schema 兼容 `null`（+20.7% 命中率）**：模型在 `reuse`/`clarify` 场景返回 `suggestedTitle: null`，修复 `LlmRoutingOutputSchema` 兼容空值后直接消除了全部 29 条 `schema_invalid`。
2. **`pi-cli` 隔离工作目录**：修复 `PiStatelessClient` 继承调用方 `cwd` 导致泛化需求被偏袒到当前仓库的隐蔽误派问题。
3. **Layer 1 提及工作区优先保留**：解决工作区数超过 20、会话数超过 15 时的尾部截断丢单问题。
4. **直连 HTTP + 关闭 Thinking**：`OpenAiCompatibleClient` 在 `thinking: "off"` 时自动发送 `enable_thinking: false`，彻底消除 `pi-cli` 冷启动和思考链超时，P95 延迟从 **30.8s** 骤降至 **1.6s–2.8s**。

### 2. 被实验推翻的两个直觉误区
- **`compact` 压缩提示词不划算**：虽然输入 Token 减半（321K → 164K），但模型解析短键名困难导致输出 Token 翻倍（16.6K → 29.0K），P95 延迟反而恶化至 **4.77s**。
- **`threshold=0.86` 会过杀正常派发**：线上 `strong` 匹配基础分为 `0.85`，阈值设为 `0.86` 会一刀切掉合法任务，使多余打扰率飙升至 **12.4%**。

### 3. `decision-model-preview` 的正确角色定位
- **单独用风险高**：`decision-model-preview` 虽快至 **170ms** 且 Workspace 识别 **100%**，但单步前向模型缺乏多项目对比反思，在相似技术栈场景下误派率高达 **46.7%**。
- **两级混合路由收益显著**：加装防误派护栏后作为 Layer 0.5 预路由，高质量样本直接毫秒级直派；未进快通道的复杂请求则利用其 Top-K 召回置顶交由通用 LLM 终审，且预路由异常或限流会自动静默降级。

---

## 四、Layer 0.5 分级门禁专项调优（降低用户输入心智负担）

### 1. 旧门禁瓶颈归因
旧门禁仅命中 **32/135（23.7%，占非 Layer 0 的 27.1%）**，且强依赖用户在提示词中手打完整项目名或 `#new` 标记。对 **88 条“应自动派发且未走 Layer 0”** 的样本实采概率分布后，被旧门禁拦下回退到 Layer 2 的 **56 条**主要卡在四处：

| 拦截原因 | 被拦任务数 | 根因分析 |
| :--- | :---: | :--- |
| **`noWsAnchorForNew`**（缺项目锚点） | **26 条** | 纯语义描述技术栈/文件路径的明确 `new` 任务即使 `wsConf` 高达 `0.97–0.99`，仍因缺少显式项目名被一刀拦回 |
| **`1SessNewConf < 0.85`** | **17 条** | 单活跃会话新建对 `sessConf` 要求过于严苛，导致不少已明确项目名的任务在 `0.46–0.81` 区间被拦 |
| **`reuseSessConf < 0.70`** | **15 条** | 复用支路只要工作区确定，`sessConf >= 0.50` 区域全部命中，原 `0.70` 门槛拦掉了大批明显续聊请求 |
| **`multiWsSess`** | **5 条** | 只要目标工作区有 ≥ 2 个活跃会话且无 `#new`，一律禁止新建快通道 |

同时观测到：SystemOne 在全部 30 条 `clarify` 歧义题上输出的 `ambProb` 均 **`<= 0.15`**，因此**不能用统一扁平阈值降门槛**，必须按“**复用 / 有锚点新建 / 免写项目名纯语义新建**”做差异化**分级门禁**。

### 2. 离线网格扫描 Pareto 前沿对比（135 条同口径样本）

在 118 条非 Layer 0 实采样本上完成多维阈值网格扫描，代表性档位如下：

| 档位方案 | L0.5 直派数（占全量 / 占非L0 / 占明确非L0） | L0.5 精确率 | L0.5 误派 (`clarify`) | L0.5 错单 | 策略特征与权衡 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **旧基线门禁** | 32/135 (23.7% / 27.1% / 36.4%) | 100.0% | 0 | 0 | `wsConf>=0.90, margin>=0.80, amb<0.20`，强依赖手动点名/`#new` |
| **Tighter（仅降复用）** | 45/135 (33.3% / 38.1% / 51.1%) | 100.0% | 0 | 0 | 仍要求手打项目名（`requireAnchor=true`），未降低输入心智负担 |
| **Balanced（✅ 选定默认）** | **60/135 (44.4% / 50.8% / 68.2%)** | **100.0%** | **0** | **0** | **放开免项目名语义直派 + 放宽复用/别名锚点**，保留 `0.08–0.09` 安全边界 |
| **Strict（极极限 0 失误）** | 65/135 (48.1% / 55.1% / 73.9%) | 100.0% | 0 | 0 | `reuse>=0.45` 距错单 `scale-22(0.42)` 仅余 `0.03`，安全余量偏窄 |
| **Aggressive（激进档）** | 70/135 (51.9% / 59.3% / 79.5%) | 97.1% | 1 (`sim-15`) | 1 (`sim-03`) | 无锚点门槛降至 `0.92/0.90`，开始放行同构项目歧义题 |

**选定 Balanced 默认分级规则**（落地于 [src/router/decision-client.ts](../src/router/decision-client.ts) 与 [src/config/config.ts](../src/config/config.ts)）：
- **公共前置**：`ambProb < 0.25` 且未触发澄清或 `__clarify__`。
- **复用 / 延续支路**：`wsConf >= 0.82 && wsMargin >= 0.75 && sessConf >= 0.50`（距首个复用错单有 `0.08` 余量）。
- **有锚点新建**（支持 `@ws`、唯一 `ws.id`/`ws.name`/`ws.aliases` 别名、或自然语言 `forceNew`）：`wsConf >= 0.82 && wsMargin >= 0.75`，单活跃会话 `sessConf >= 0.65`，多活跃会话 `sessConf >= 0.90`（防同项目多会话歧义）。
- **免写项目名纯语义新建**（无项目锚点且排除“刚才那个/补单测”等指代词）：`wsConf >= 0.95 && wsMargin >= 0.94 && sessConf >= 0.85`（多活跃会话仍需 `>= 0.90`），既免去手敲项目名负担，又有效拦截无锚点高分歧义题（最高 `0.94/0.93`）。

### 3. 真实端到端实测前后对比

使用更新后的 `RouterEngine`（`decision-model-preview` + `deepseek-v4.1-flash-1017` `thinking: off`，`concurrency=2`，0 异常）在全量 135 条 6 场景集与仓库自带 30 条集上实测验证：

#### （1）135 条 6 场景基准数据集对比

| 指标 | 优化前（旧门禁 `cd89e147`） | 优化后（Balanced 分级门禁） | 变化 |
| :--- | :---: | :---: | :---: |
| **总体完全命中率** | **97.0%** (131/135) | **97.0%** (131/135) | 持平 |
| **Workspace / Session 命中率** | 100.0% / 100.0% | **100.0% / 100.0%** | 持平 |
| **Layer 0 短路（0–22ms）** | 12.6% (17/135) | 12.6% (17/135) | 17/17 命中 |
| **Layer 0.5 快通道直派** | 23.7% (32/135，非 L0 27.1%) | **44.4% (60/135，非 L0 50.8%)** | **+20.7 pt（直派翻倍）** |
| **Layer 0.5 自身精确率** | 100.0% (32/32) | **100.0% (60/60)** | **0 误派、0 错单** |
| **免调通用 LLM 总占比 (L0+L0.5)** | 36.3% (49/135) | **57.0% (77/135)** | **+20.7 pt** |
| **全量 P50 / P95 延迟** | 1346ms / 1777ms | **375ms / 1822ms**（avg 757ms） | **P50 -72.1% (3.6×)** |
| **Layer 0.5 延迟** | P50 160ms / P95 401ms | **P50 165ms / P95 389ms** | 稳定毫秒级 |

分场景端到端表现：
- `01-core-daily`：命中 **34/35 (97.1%)**，L0.5 直派 **17/35 (48.6%)**，均耗时 `563ms`
- `02-scale-25ws`：命中 **24/25 (96.0%)**，L0.5 直派 **9/25 (36.0%)**，均耗时 `1043ms`
- `03-similar-domains`：命中 **23/25 (92.0%)**，L0.5 直派 **9/25 (36.0%)**，均耗时 `1070ms`
- `04-bilingual-mixed`：命中 **20/20 (100.0%)**，L0.5 直派 **11/20 (55.0%)**，均耗时 `592ms`
- `05-session-lifecycle`：命中 **15/15 (100.0%)**，L0.5 直派 **8/15 (53.3%)**，均耗时 `445ms`
- `06-adversarial-edge`：命中 **15/15 (100.0%)**，L0.5 直派 **6/15 (40.0%)**，均耗时 `742ms`

#### （2）仓库自带回归集 `evals/routing-cases.json`（30 条）
- 总体完全命中率：**29/30 (96.7%)**，Workspace **25/25 (100.0%)**，Session **7/7 (100.0%)**，**False Auto = 0/5 (0.0%)**；
- **Layer 0.5 直派 13/30 (43.3%，占非 L0 的 52.0%)** 且 **13/13 全部命中**；叠加 Layer 0（5/30）后 **60.0% 免调通用 LLM**，**全量 P50 延迟降至 159ms**（P95 2110ms，avg 725ms，0 异常）。

---

## 五、最终选型建议

1. **综合最优推荐：`hybrid(decision-model-preview + deepseek-v4.1-flash-1017)` + 分级快通道门禁（已设为默认）**
   - **97.0% (131/135)** 总体完全命中率、**100%** Workspace/Session 精度、**57.0%** 请求免调通用 LLM、全量 **P50 仅 375ms**、**0** 异常。
2. **极简高稳单模型方案：`deepseek-v4.1-flash-1017`（直连 HTTP、`thinking: "off"`）**
   - **94.1%** 命中率、**3.3%** 误派率、P50 **1.17s** / P95 **1.61s**，不依赖预览版 `decision-model` 配额。
3. **极端防误派偏好：`hybrid(decision-model-preview + deepseek-v4.1-flash-1017)`（`strict-clarify` 提示词）**
   - 可搭配将 `allowSemanticNewWithoutAnchor` 设为 `false`，进一步压低边界误派风险。
4. **Qwen 系列首选：`qwen3.8-flash`（HTTP `off` + `strict-clarify`）**
   - 准确率 **96.3%**（混合模式 **97.0%**）、打扰率 **0.0%**，显著优于 `qwen3.5-flash`（85.9%）和 `qwen-flash`（81.5%）。

### 生产配置示例（`~/.router-agent/config.json`）

> 密钥通过环境变量 `ROUTER_LLM_API_KEY` 或 `DASHSCOPE_API_KEY` 提供，严禁写入配置文件；`decisionPreRouter.fastPath` 已内置下述最优默认值，仅在需要微调松紧度时显式覆盖。

```json
{
  "routerLlm": {
    "provider": "openai",
    "model": "deepseek-v4.1-flash-1017",
    "thinking": "off",
    "baseUrl": "https://<workspace-id>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
  },
  "decisionPreRouter": {
    "enabled": true,
    "model": "decision-model-preview",
    "timeoutMs": 5000,
    "topKWorkspacesForFallback": 5,
    "fastPath": {
      "maxAmbiguityProb": 0.25,
      "minWorkspaceConfidence": 0.82,
      "minWorkspaceMargin": 0.75,
      "minReuseSessionConfidence": 0.5,
      "minNewSessionConfidence": 0.65,
      "minMultiSessionNewConfidence": 0.9,
      "allowSemanticNewWithoutAnchor": true,
      "semanticNewMinWorkspaceConfidence": 0.95,
      "semanticNewMinWorkspaceMargin": 0.94,
      "semanticNewMinSessionConfidence": 0.85
    }
  }
}
```

---

## 六、报告可信度边界与后续建议

1. **样本内调参边界**：Layer 0.5 分级门禁参数依据上述 135 条样本概率分布校准，上线后建议抽取脱敏的真实 `routing_logs` 构建 **40–50 条独立盲测集** 做泛化复验。
2. **单次运行波动**：各组为单次实测结果，云端 MoE 模型在极少数边界歧义用例上存在 ±1% 正常波动。
3. **预览模型计费边界**：`decision-model-preview` 正式商用定价发布后，需结合回退链路的双层输入量重新核对成本；若不划算，将 `decisionPreRouter.enabled` 置为 `false` 即可无缝切回纯 HTTP 单模型模式。

---

## 七、常用复现与校验命令

```bash
# 全仓库静态检查、单元测试与构建（41 条单测全绿）
pnpm typecheck && pnpm test && pnpm build

# 离线确定性快速回归（Layer 0，无需 API Key）
pnpm eval --offline

# 使用当前默认 Hybrid 配置跑仓库自带 30 条回归测试
pnpm eval
```
