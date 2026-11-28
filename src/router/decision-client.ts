import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../config/config.js';
import type { SessionCard } from '../store/session-repo.js';
import type { WorkspaceProfile } from '../store/workspace-repo.js';
import type { ExplicitParseResult } from './explicit-parser.js';
import type { RouterTokenUsage } from './llm-client.js';
import type { RoutingCandidate, RoutingDecision } from './types.js';

export interface SystemOneChoiceQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

export interface SystemOneNoulQuestion {
  type: 'noul';
  instructions: string;
}

export type SystemOneQuestion = SystemOneChoiceQuestion | SystemOneNoulQuestion;

export interface SystemOneRequest {
  model: string;
  state: unknown;
  questions: Record<string, SystemOneQuestion>;
}

export interface SystemOneAnswerChoice {
  type: 'choice';
  choice: string;
  confidence?: number;
  probabilities?: Record<string, number>;
}

export interface SystemOneAnswerNoul {
  type: 'noul';
  noul: number;
  confidence?: number;
  probabilities?: Record<string, number>;
}

export interface SystemOneResponse {
  model: string;
  request_id?: string;
  answers: Record<string, SystemOneAnswerChoice | SystemOneAnswerNoul>;
  usage?: {
    input_tokens?: number;
  };
  latency_ms?: number;
}

export interface SystemOneClient {
  readonly label: string;
  decide(
    payload: SystemOneRequest,
    reportUsage?: (usage: RouterTokenUsage) => void,
  ): Promise<SystemOneResponse>;
}

export interface DecisionEvalResult {
  topWorkspaceIds: string[];
  fastPathDecision: RoutingDecision | null;
  rawDecision: RoutingDecision;
}

export function normalizeSystemOneUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/systemone')) return trimmed;
  if (trimmed.endsWith('/compatible-mode/v1')) return `${trimmed}/systemone`;
  return `${trimmed}/compatible-mode/v1/systemone`;
}

export function createSystemOneClient(options: {
  endpointUrl: string;
  apiKey: string;
  model?: string;
  timeoutMs?: number;
}): SystemOneClient {
  const model = options.model || 'decision-model-preview';
  const timeoutMs = options.timeoutMs ?? 5_000;
  const endpointUrl = normalizeSystemOneUrl(options.endpointUrl);

  return {
    label: `systemone:${model}`,
    async decide(payload, reportUsage) {
      const body = JSON.stringify({
        ...payload,
        model,
      });

      const maxAttempts = 2;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const res = await fetch(endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${options.apiKey}`,
          },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.status === 429 && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          continue;
        }

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw new Error(`SystemOne API 错误 (${res.status}): ${errBody.slice(0, 300)}`);
        }

        const data = (await res.json()) as SystemOneResponse;
        const inTokens =
          typeof data.usage?.input_tokens === 'number' && Number.isSafeInteger(data.usage.input_tokens)
            ? data.usage.input_tokens
            : null;
        if (inTokens !== null) {
          reportUsage?.({
            inputTokens: inTokens,
            outputTokens: 0,
            totalTokens: inTokens,
          });
        }
        return data;
      }

      throw new Error('SystemOne API 错误 (429): 重试次数耗尽');
    },
  };
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function isDashScopeEndpoint(baseUrl?: string | null): boolean {
  return typeof baseUrl === 'string' && /aliyuncs\.com/i.test(baseUrl);
}

export function readPiAliyunCredentials(): { baseUrl: string | null; apiKey: string | null } {
  if (process.env.VITEST || process.env.ROUTER_DISABLE_PI_CREDENTIALS === '1') {
    return { baseUrl: null, apiKey: null };
  }
  const piDir = path.join(os.homedir(), '.pi', 'agent');
  const modelsCfg = readJsonSafe(path.join(piDir, 'models.json'));
  const authCfg = readJsonSafe(path.join(piDir, 'auth.json'));

  const aliyunProvider = (
    modelsCfg?.providers && typeof modelsCfg.providers === 'object'
      ? (modelsCfg.providers as Record<string, unknown>).aliyun
      : null
  ) as { baseUrl?: string } | null;

  const aliyunAuth = authCfg?.aliyun as
    | string
    | { key?: string; apiKey?: string; token?: string; accessToken?: string }
    | undefined;

  const apiKey =
    typeof aliyunAuth === 'string'
      ? aliyunAuth
      : aliyunAuth?.key || aliyunAuth?.apiKey || aliyunAuth?.token || aliyunAuth?.accessToken || null;

  return {
    baseUrl: aliyunProvider?.baseUrl ?? null,
    apiKey,
  };
}

export function createDecisionClientFromConfig(config: AppConfig): SystemOneClient | null {
  if (!config.decisionPreRouter.enabled) return null;
  const piCreds = readPiAliyunCredentials();
  const apiKey = process.env.DASHSCOPE_API_KEY || process.env.ROUTER_LLM_API_KEY || piCreds.apiKey;
  const rawBaseUrl =
    config.decisionPreRouter.baseUrl ||
    process.env.DASHSCOPE_SYSTEMONE_URL ||
    config.routerLlm.baseUrl ||
    process.env.ROUTER_LLM_BASE_URL ||
    piCreds.baseUrl;
  if (!apiKey || !rawBaseUrl) return null;

  const explicitlyEnabledEndpoint =
    Boolean(config.decisionPreRouter.baseUrl) ||
    Boolean(process.env.DASHSCOPE_SYSTEMONE_URL) ||
    Boolean(process.env.DASHSCOPE_API_KEY) ||
    isDashScopeEndpoint(rawBaseUrl);
  if (!explicitlyEnabledEndpoint) return null;

  return createSystemOneClient({
    endpointUrl: rawBaseUrl,
    apiKey,
    model: config.decisionPreRouter.model,
    timeoutMs: config.decisionPreRouter.timeoutMs,
  });
}

function deriveShortTitle(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  return cleaned.length > 16 ? `${cleaned.slice(0, 16)}…` : cleaned || '新任务';
}

function formatAge(iso: string, now: Date): string {
  const diffMs = Math.max(0, now.getTime() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function buildWorkspaceShortLabel(ws: WorkspaceProfile): string {
  const aliases = ws.aliases.length > 0 ? ` (${ws.aliases.join('/')})` : '';
  return `${ws.id}${aliases} - ${ws.techStack.slice(0, 3).join(',')}`.slice(0, 80);
}

function buildSessionShortLabel(s: SessionCard): string {
  return `[${s.workspaceId}] ${s.title}`.slice(0, 80);
}

function buildCandidatesFromProbs(params: {
  wsProbs: Record<string, number>;
  wsMap: Map<string, WorkspaceProfile>;
  primaryWs: WorkspaceProfile | null;
  primaryAction: 'reuse' | 'new' | 'carry_over';
  primarySession: SessionCard | null;
}): RoutingCandidate[] {
  const candidates: RoutingCandidate[] = [];
  const seen = new Set<string>();

  const pushUnique = (c: RoutingCandidate) => {
    const key = `${c.workspaceId}:${c.action}:${c.sessionId ?? 'new'}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(c);
    }
  };

  if (params.primaryWs) {
    if (params.primarySession && params.primaryAction !== 'new') {
      pushUnique({
        workspaceId: params.primaryWs.id,
        action: params.primaryAction,
        sessionId: params.primarySession.id,
        label: `${params.primaryWs.id} | ${params.primaryAction === 'carry_over' ? '带摘要延续' : '复用'} #${params.primarySession.id} ${params.primarySession.title}`,
        hint: params.primarySession.summary.slice(0, 50),
      });
    }
    pushUnique({
      workspaceId: params.primaryWs.id,
      action: 'new',
      sessionId: null,
      label: `${params.primaryWs.id} | 新建会话`,
      hint: params.primaryWs.description.slice(0, 50),
    });
  }

  const rankedWs = Object.entries(params.wsProbs)
    .filter(([id]) => id !== '__clarify__' && params.wsMap.has(id))
    .sort((a, b) => b[1] - a[1]);

  for (const [wsId] of rankedWs) {
    if (candidates.length >= 4) break;
    const ws = params.wsMap.get(wsId)!;
    pushUnique({
      workspaceId: ws.id,
      action: 'new',
      sessionId: null,
      label: `${ws.id} | 新建会话`,
      hint: ws.description.slice(0, 50),
    });
  }

  return candidates;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasUniqueAliasMention(
  text: string,
  resolvedWs: WorkspaceProfile,
  candidateWorkspaces: WorkspaceProfile[],
): boolean {
  const lower = text.toLowerCase();
  const matchedIds = candidateWorkspaces
    .filter((ws) =>
      [ws.id, ws.name, ...ws.aliases].some((target) => {
        if (!target || target.length < 3) return false;
        const re = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(target.toLowerCase())}(?:$|[^a-z0-9_-])`);
        return re.test(lower);
      }),
    )
    .map((ws) => ws.id);

  return matchedIds.length === 1 && matchedIds[0] === resolvedWs.id;
}

function shouldAllowFastPath(params: {
  config: AppConfig;
  needsClarification: boolean;
  resolvedWs: WorkspaceProfile | null;
  wsChoice: string;
  wsConf: number;
  wsMargin: number;
  sessChoice: string;
  sessConf: number;
  ambProb: number;
  resolvedSession: SessionCard | null;
  signals: ExplicitParseResult;
  uniqueMentionedWorkspaceId: string | null;
  eligibleSessions: SessionCard[];
  candidateWorkspaces: WorkspaceProfile[];
}): boolean {
  const {
    config,
    needsClarification,
    resolvedWs,
    wsChoice,
    wsConf,
    wsMargin,
    sessChoice,
    sessConf,
    ambProb,
    resolvedSession,
    signals,
    uniqueMentionedWorkspaceId,
    eligibleSessions,
    candidateWorkspaces,
  } = params;
  const fp = config.decisionPreRouter.fastPath;

  if (
    needsClarification ||
    !resolvedWs ||
    wsChoice === '__clarify__' ||
    sessChoice === '__clarify__' ||
    ambProb >= fp.maxAmbiguityProb
  ) {
    return false;
  }

  // 复用分支：工作区已形成高置信区分时，会话匹配门槛放宽至 minReuseSessionConfidence（实测 0.50 以上 0 失误）
  if (resolvedSession) {
    return (
      wsConf >= fp.minWorkspaceConfidence &&
      wsMargin >= fp.minWorkspaceMargin &&
      sessConf >= fp.minReuseSessionConfidence
    );
  }

  // 新建分支：保留指代词保护，避免把“刚才那个/补单测”等延续型表达误新开会话
  if (signals.hasDeicticReference && !signals.forceNew) {
    return false;
  }

  const wsEligibleSessions = eligibleSessions.filter((s) => s.workspaceId === resolvedWs.id);
  const hasWorkspaceAnchor =
    Boolean(signals.explicitWorkspace) ||
    uniqueMentionedWorkspaceId === resolvedWs.id ||
    signals.forceNew ||
    hasUniqueAliasMention(signals.cleanedPrompt, resolvedWs, candidateWorkspaces);

  if (hasWorkspaceAnchor) {
    if (wsConf < fp.minWorkspaceConfidence || wsMargin < fp.minWorkspaceMargin) {
      return false;
    }
    if (wsEligibleSessions.length === 0 || signals.forceNew) return true;
    if (wsEligibleSessions.length === 1) {
      return sessChoice === '__new__' && sessConf >= fp.minNewSessionConfidence;
    }
    return sessChoice === '__new__' && sessConf >= fp.minMultiSessionNewConfidence;
  }

  // 无项目名纯语义新建：采用更高分层门槛，既免去手打项目名心智负担，又拦住同构项目高分歧义
  if (!fp.allowSemanticNewWithoutAnchor) return false;
  if (
    wsConf < fp.semanticNewMinWorkspaceConfidence ||
    wsMargin < fp.semanticNewMinWorkspaceMargin
  ) {
    return false;
  }

  if (wsEligibleSessions.length === 0) return true;
  if (wsEligibleSessions.length === 1) {
    return sessChoice === '__new__' && sessConf >= fp.semanticNewMinSessionConfidence;
  }
  return (
    sessChoice === '__new__' &&
    sessConf >= Math.max(fp.semanticNewMinSessionConfidence, fp.minMultiSessionNewConfidence)
  );
}

export async function evaluateWithDecisionModel(params: {
  config: AppConfig;
  client: SystemOneClient;
  modelName?: string;
  signals: ExplicitParseResult;
  workspaces: WorkspaceProfile[];
  activeSessions: SessionCard[];
  now: Date;
}): Promise<DecisionEvalResult> {
  const { config, client, signals, workspaces, activeSessions, now } = params;

  const candidateWorkspaces = signals.explicitWorkspace
    ? [signals.explicitWorkspace]
    : workspaces.slice(0, 250);

  const scopedSessions = signals.explicitWorkspace
    ? activeSessions.filter((s) => s.workspaceId === signals.explicitWorkspace!.id)
    : activeSessions;

  const staleMs = config.routing.staleSessionDays * 24 * 60 * 60 * 1000;
  const eligibleSessions = signals.forceNew
    ? []
    : scopedSessions
        .filter((s) => {
          if (s.status === 'done') return false;
          const ageMs = Math.max(0, now.getTime() - Date.parse(s.lastActiveAt));
          return ageMs <= staleMs;
        })
        .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
        .slice(0, 250);

  // 完整结构化上下文放入 state，criteria 放极简短标签，避免重复序列化翻倍消耗 Token
  const statePayload = {
    currentTime: now.toISOString(),
    userPrompt: signals.cleanedPrompt,
    lockedWorkspaceId: signals.explicitWorkspace?.id ?? null,
    forceNew: signals.forceNew,
    hasDeicticReference: signals.hasDeicticReference,
    workspaces: candidateWorkspaces.map((w) => ({
      id: w.id,
      aliases: w.aliases,
      desc: w.description,
      stack: w.techStack,
      branch: w.gitBranch,
      recentPaths: w.recentPaths.slice(0, 5),
      recentCommits: w.recentCommits.slice(0, 2),
    })),
    activeSessions: eligibleSessions.map((s) => ({
      id: s.id,
      ws: s.workspaceId,
      title: s.title,
      summary: s.summary,
      modules: s.touchedModules.slice(0, 6),
      status: s.status,
      turns: s.turnCount,
      age: formatAge(s.lastActiveAt, now),
    })),
  };

  const questions: Record<string, SystemOneQuestion> = {};

  if (!signals.explicitWorkspace) {
    const wsCriteria: Record<string, string> = {};
    for (const ws of candidateWorkspaces) {
      wsCriteria[ws.id] = buildWorkspaceShortLabel(ws);
    }
    wsCriteria.__clarify__ =
      '线索不足、多项目同等合理或跨项目未指明主次、引用不存在项目、闲聊或注入';

    questions.workspace = {
      type: 'choice',
      instructions:
        '结合 state.workspaces 判断 state.userPrompt 属于哪个工作区 ID。若存在明确工作区名/别名/路径/独有栈或模块线索请直接选该工作区；若线索泛化、多个同构项目同等合理或存在冲突/不存在标识，选 __clarify__。',
      criteria: wsCriteria,
    };
  }

  if (eligibleSessions.length > 0) {
    const sessCriteria: Record<string, string> = {};
    for (const s of eligibleSessions) {
      sessCriteria[s.id] = buildSessionShortLabel(s);
    }
    sessCriteria.__new__ = '开启新会话（新独立主题）';
    sessCriteria.__clarify__ = '需求歧义需先确认';

    questions.target_session = {
      type: 'choice',
      instructions:
        '结合 state.activeSessions 判断 state.userPrompt 是否明显延续某个活跃 Session（同一具体功能/Bug/模块）。如果是新独立主题选 __new__；若存在明显歧义无法确定选 __clarify__。',
      criteria: sessCriteria,
    };
  }

  questions.is_ambiguous = {
    type: 'noul',
    instructions:
      'userPrompt 是否存在明显歧义（例如未指明具体项目且多个项目技术栈相同、同时牵涉多个项目、同项目存在多个相似活跃会话未指明哪个、引用不存在的标识且无明确项目特征、或无关闲聊），必须先向用户澄清？',
  };

  const response = await client.decide({
    model: params.modelName || config.decisionPreRouter.model,
    state: statePayload,
    questions,
  });

  const wsMap = new Map(workspaces.map((w) => [w.id, w]));
  const sessMap = new Map(eligibleSessions.map((s) => [s.id.toLowerCase(), s]));

  const wsAns = response.answers.workspace as SystemOneAnswerChoice | undefined;
  const sessAns = response.answers.target_session as SystemOneAnswerChoice | undefined;
  const ambAns = response.answers.is_ambiguous as SystemOneAnswerNoul | undefined;

  const wsProbs = wsAns?.probabilities ?? {};
  const wsChoice = signals.explicitWorkspace
    ? signals.explicitWorkspace.id
    : wsAns?.choice ?? '__clarify__';
  const wsConf = signals.explicitWorkspace ? 1 : wsAns?.confidence ?? wsProbs[wsChoice] ?? 0;

  const nonClarifyEntries = Object.entries(wsProbs)
    .filter(([id]) => id !== '__clarify__' && wsMap.has(id))
    .sort((a, b) => b[1] - a[1]);

  const topK = config.decisionPreRouter.topKWorkspacesForFallback;
  const topWorkspaceIds = signals.explicitWorkspace
    ? [signals.explicitWorkspace.id]
    : Array.from(
        new Set([
          ...(wsChoice !== '__clarify__' && wsMap.has(wsChoice) ? [wsChoice] : []),
          ...nonClarifyEntries.map(([id]) => id),
        ]),
      ).slice(0, topK);

  const nonClarifyProbs = nonClarifyEntries.map(([, p]) => p);
  const wsMargin =
    nonClarifyProbs.length >= 2
      ? Number((nonClarifyProbs[0]! - nonClarifyProbs[1]!).toFixed(3))
      : 1;

  const resolvedWs = wsChoice !== '__clarify__' ? wsMap.get(wsChoice) ?? null : null;
  const ambProb = ambAns?.noul ?? 0;

  const sessChoice = sessAns?.choice ?? '__new__';
  const sessProbs = sessAns?.probabilities ?? {};
  const sessConf = sessAns?.confidence ?? sessProbs[sessChoice] ?? 1;
  const sessNonSpecialProbs = Object.entries(sessProbs)
    .filter(([id]) => id !== '__new__' && id !== '__clarify__')
    .map(([, p]) => p)
    .sort((a, b) => b - a);
  const sessMargin =
    sessNonSpecialProbs.length >= 2
      ? Number((sessNonSpecialProbs[0]! - sessNonSpecialProbs[1]!).toFixed(3))
      : 1;

  let resolvedSession =
    !signals.forceNew && sessChoice !== '__new__' && sessChoice !== '__clarify__'
      ? sessMap.get(sessChoice.toLowerCase()) ?? null
      : null;

  if (resolvedSession && resolvedWs && resolvedSession.workspaceId !== resolvedWs.id) {
    resolvedSession = null;
  }

  const uniqueMentionedWorkspaceId =
    signals.mentionedWorkspaces.length === 1 ? signals.mentionedWorkspaces[0]!.id : null;

  let score = resolvedWs ? wsConf : Math.min(wsConf, 0.5);
  if (uniqueMentionedWorkspaceId && resolvedWs?.id === uniqueMentionedWorkspaceId) {
    score += 0.05;
  }
  if (candidateWorkspaces.length >= 15 && wsMargin >= 0.35 && score >= 0.65 && ambProb < 0.25) {
    score = Math.max(score, 0.84);
  }
  if (ambProb >= 0.5) {
    score -= 0.35;
  } else if (ambProb >= 0.3) {
    score -= 0.15;
  }
  if (wsMargin < 0.2 && !signals.explicitWorkspace) {
    score -= 0.15;
  }
  if (resolvedSession && sessConf < 0.45 && sessMargin < 0.2) {
    score = Math.min(score, sessConf);
  }
  const finalConfidence = Number(Math.min(1, Math.max(0, score)).toFixed(2));

  const explicitClarify =
    !resolvedWs ||
    wsChoice === '__clarify__' ||
    sessChoice === '__clarify__' ||
    ambProb >= 0.55;

  const needsClarification =
    explicitClarify || finalConfidence < config.routing.autoExecuteThreshold;

  let finalAction: 'reuse' | 'new' | 'carry_over' | 'clarify';
  let finalSessionId: string | null = null;
  let sourceSessionId: string | null = null;

  if (needsClarification) {
    finalAction = 'clarify';
  } else if (resolvedSession) {
    if (resolvedSession.turnCount >= config.routing.carryOverTurnLimit) {
      finalAction = 'carry_over';
      sourceSessionId = resolvedSession.id;
    } else {
      finalAction = 'reuse';
      finalSessionId = resolvedSession.id;
    }
  } else {
    finalAction = 'new';
  }

  const breakdown = [
    `ws=${wsChoice}(conf=${wsConf.toFixed(2)},margin=${wsMargin.toFixed(2)})`,
    `sess=${sessChoice}(conf=${sessConf.toFixed(2)})`,
    `amb=${ambProb.toFixed(2)}`,
    typeof response.latency_ms === 'number' ? `serverMs=${response.latency_ms}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  const primaryActionForCandidate: 'reuse' | 'new' | 'carry_over' =
    finalAction === 'clarify' ? (resolvedSession ? 'reuse' : 'new') : finalAction;

  const candidates = buildCandidatesFromProbs({
    wsProbs,
    wsMap,
    primaryWs: resolvedWs,
    primaryAction: primaryActionForCandidate,
    primarySession: resolvedSession,
  });

  const reason = needsClarification
    ? `SystemOne 检测到歧义或低置信度 (amb=${ambProb.toFixed(2)}, wsConf=${wsConf.toFixed(2)})`
    : resolvedSession
      ? `SystemOne 命中 ${resolvedWs!.id} 并关联会话 #${resolvedSession.id}`
      : `SystemOne 命中工作区 ${resolvedWs!.id}，新建会话`;

  const rawDecision: RoutingDecision = {
    workspaceId: resolvedWs?.id ?? null,
    action: finalAction,
    sessionId: finalAction === 'reuse' ? finalSessionId : null,
    sourceSessionId,
    confidence: finalConfidence,
    confidenceBreakdown: breakdown,
    reason,
    suggestedTitle: deriveShortTitle(signals.cleanedPrompt),
    needsClarification,
    candidates,
    cleanedPrompt: signals.cleanedPrompt,
    source: 'decision',
  };

  // 两级混合路由分级快通道护栏：区分复用 / 有锚点新建 / 免写项目名语义新建，兼顾高命中与低误派
  const fastPathDecision = shouldAllowFastPath({
    config,
    needsClarification,
    resolvedWs,
    wsChoice,
    wsConf,
    wsMargin,
    sessChoice,
    sessConf,
    ambProb,
    resolvedSession,
    signals,
    uniqueMentionedWorkspaceId,
    eligibleSessions,
    candidateWorkspaces,
  })
    ? rawDecision
    : null;

  return {
    topWorkspaceIds,
    fastPathDecision,
    rawDecision,
  };
}

export async function probeDecisionClient(
  client: SystemOneClient,
  model?: string,
): Promise<{ ok: boolean; latencyMs: number; label: string; detail: string }> {
  const start = Date.now();
  const targetModel = model?.trim() || client.label.replace(/^systemone:/, '') || 'decision-model-preview';
  try {
    const res = await client.decide({
      model: targetModel,
      state: { userPrompt: 'ping' },
      questions: {
        is_ambiguous: {
          type: 'noul',
          instructions: 'is ping ambiguous?',
        },
      },
    });
    const latencyMs = Date.now() - start;
    const ok = Boolean(res && res.answers && typeof res.answers === 'object');
    const serverPart = typeof res.latency_ms === 'number' ? `, 服务端 ${res.latency_ms}ms` : '';
    return {
      ok,
      latencyMs,
      label: client.label,
      detail: ok ? `连接成功 (${latencyMs}ms${serverPart})` : '返回结构异常',
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    return {
      ok: false,
      latencyMs,
      label: client.label,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
