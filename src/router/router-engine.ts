import type { AppConfig } from '../config/config.js';
import type { SessionCard } from '../store/session-repo.js';
import type { WorkspaceProfile } from '../store/workspace-repo.js';
import { computeConfidence } from './confidence.js';
import { parseExplicitSignals } from './explicit-parser.js';
import {
  evaluateWithDecisionModel,
  type SystemOneClient,
} from './decision-client.js';
import type { RouterLlmClient } from './llm-client.js';
import {
  buildRoutingSystemPrompt,
  buildRoutingUserPrompt,
  type RoutingPromptInput,
} from './prompt-builder.js';
import {
  LlmRoutingOutputSchema,
  type RoutingCandidate,
  type RoutingDecision,
} from './types.js';

export interface RouteRequest {
  prompt: string;
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  now?: Date;
}

function selectCandidateWorkspaces(
  workspaces: WorkspaceProfile[],
  mentioned: WorkspaceProfile[],
  maxWorkspaces: number,
): WorkspaceProfile[] {
  if (workspaces.length <= maxWorkspaces && mentioned.length === 0) {
    return workspaces;
  }
  const picked: WorkspaceProfile[] = [];
  const seen = new Set<string>();
  for (const ws of mentioned) {
    if (seen.has(ws.id)) continue;
    seen.add(ws.id);
    picked.push(ws);
    if (picked.length >= maxWorkspaces) return picked;
  }
  for (const ws of workspaces) {
    if (seen.has(ws.id)) continue;
    seen.add(ws.id);
    picked.push(ws);
    if (picked.length >= maxWorkspaces) break;
  }
  return picked;
}

function selectPromptSessions(
  sessions: SessionCard[],
  maxPerWorkspace: number,
  maxTotal: number,
  prioritizedWorkspaceIds?: Set<string>,
): SessionCard[] {
  const sorted = [...sessions]
    .filter((s) => s.status !== 'archived')
    .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt));

  const perWsCount = new Map<string, number>();
  const pickedIds = new Set<string>();
  const picked: SessionCard[] = [];

  const tryPick = (s: SessionCard) => {
    if (picked.length >= maxTotal || pickedIds.has(s.id)) return;
    const count = perWsCount.get(s.workspaceId) ?? 0;
    if (count >= maxPerWorkspace) return;
    perWsCount.set(s.workspaceId, count + 1);
    pickedIds.add(s.id);
    picked.push(s);
  };

  if (prioritizedWorkspaceIds && prioritizedWorkspaceIds.size > 0) {
    for (const s of sorted) {
      if (prioritizedWorkspaceIds.has(s.workspaceId)) {
        tryPick(s);
      }
      if (picked.length >= maxTotal) break;
    }
  }

  for (const s of sorted) {
    tryPick(s);
    if (picked.length >= maxTotal) break;
  }
  return picked;
}

function deriveShortTitle(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  return cleaned.length > 16 ? `${cleaned.slice(0, 16)}…` : cleaned || '新任务';
}

function buildCandidates(params: {
  primaryWs: WorkspaceProfile | null;
  primaryAction: 'reuse' | 'new' | 'carry_over';
  primarySession: SessionCard | null;
  runnerUpWs: WorkspaceProfile | null;
  runnerUpSession: SessionCard | null;
  workspaces: WorkspaceProfile[];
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

  if (params.runnerUpWs) {
    if (params.runnerUpSession) {
      pushUnique({
        workspaceId: params.runnerUpWs.id,
        action: 'reuse',
        sessionId: params.runnerUpSession.id,
        label: `${params.runnerUpWs.id} | 复用 #${params.runnerUpSession.id} ${params.runnerUpSession.title}`,
        hint: params.runnerUpSession.summary.slice(0, 50),
      });
    } else {
      pushUnique({
        workspaceId: params.runnerUpWs.id,
        action: 'new',
        sessionId: null,
        label: `${params.runnerUpWs.id} | 新建会话`,
        hint: params.runnerUpWs.description.slice(0, 50),
      });
    }
  }

  // 兜底补充最近活跃工作区的新建选项
  for (const ws of params.workspaces.slice(0, 3)) {
    if (candidates.length >= 4) break;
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

export interface RouterPromptHooks {
  buildSystemPrompt?: () => string;
  buildUserPrompt?: (input: RoutingPromptInput) => string;
}

export class RouterEngine {
  constructor(
    private readonly config: AppConfig,
    private readonly llmClient: RouterLlmClient,
    private readonly promptHooks?: RouterPromptHooks,
    private readonly decisionClient?: SystemOneClient,
  ) {}

  async route(req: RouteRequest): Promise<RoutingDecision> {
    const prompt = req.prompt.trim();
    if (!prompt) {
      throw new Error('输入需求不能为空');
    }
    if (req.workspaces.length === 0) {
      throw new Error(
        '尚未添加任何工作区，请使用 `ra ws add <目录>` 或在桌面端点击「添加工作区」选择本地项目目录。',
      );
    }

    const now = req.now ?? new Date();
    const activeSessions = req.sessions.filter((s) => s.status !== 'archived');
    const signals = parseExplicitSignals(prompt, req.workspaces, activeSessions);

    // Layer 0-A: 显式指定 Session (#s01) -> 100% 确定性短路
    if (signals.explicitSession) {
      const target = signals.explicitSession;
      const shouldCarryOver = target.turnCount >= this.config.routing.carryOverTurnLimit;
      const action = shouldCarryOver ? 'carry_over' : 'reuse';
      return {
        workspaceId: target.workspaceId,
        action,
        sessionId: shouldCarryOver ? null : target.id,
        sourceSessionId: shouldCarryOver ? target.id : null,
        confidence: 1,
        confidenceBreakdown: 'explicit_session=1.00',
        reason: shouldCarryOver
          ? `显式指定 #${target.id}，但轮次已达上限，自动带摘要新建`
          : `显式指定复用 #${target.id}`,
        suggestedTitle: target.title,
        needsClarification: false,
        candidates: [],
        cleanedPrompt: signals.cleanedPrompt,
        source: 'explicit',
      };
    }

    // Layer 0-B: 显式指定 @workspace + #new -> 100% 确定性短路
    if (signals.explicitWorkspace && signals.forceNew) {
      return {
        workspaceId: signals.explicitWorkspace.id,
        action: 'new',
        sessionId: null,
        sourceSessionId: null,
        confidence: 1,
        confidenceBreakdown: 'explicit_workspace_and_new=1.00',
        reason: `显式指定在 ${signals.explicitWorkspace.id} 新建会话`,
        suggestedTitle: deriveShortTitle(signals.cleanedPrompt),
        needsClarification: false,
        candidates: [],
        cleanedPrompt: signals.cleanedPrompt,
        source: 'explicit',
      };
    }

    // Layer 0-C: "继续刚才那个" 且存在近期活跃 Session -> 确定性短路
    if (signals.continueRecent && !signals.forceNew) {
      const scoped = signals.explicitWorkspace
        ? activeSessions.filter((s) => s.workspaceId === signals.explicitWorkspace!.id)
        : activeSessions;
      const latest = [...scoped].sort(
        (a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt),
      )[0];

      if (latest) {
        const shouldCarryOver = latest.turnCount >= this.config.routing.carryOverTurnLimit;
        return {
          workspaceId: latest.workspaceId,
          action: shouldCarryOver ? 'carry_over' : 'reuse',
          sessionId: shouldCarryOver ? null : latest.id,
          sourceSessionId: shouldCarryOver ? latest.id : null,
          confidence: 0.95,
          confidenceBreakdown: 'explicit_continue_recent=0.95',
          reason: `根据延续指令自动定位最近活跃会话 #${latest.id}`,
          suggestedTitle: latest.title,
          needsClarification: false,
          candidates: [],
          cleanedPrompt: signals.cleanedPrompt,
          source: 'explicit',
        };
      }
    }

    // Layer 0.5: 可选 System One 决策模型预路由（高置信快通道放行 + Top-K 候选置顶预筛，异常静默降级至 Layer 2）
    let decisionTopWorkspaces: WorkspaceProfile[] = [];
    if (this.decisionClient) {
      try {
        const preResult = await evaluateWithDecisionModel({
          config: this.config,
          client: this.decisionClient,
          signals,
          workspaces: req.workspaces,
          activeSessions,
          now,
        });
        if (preResult.fastPathDecision) {
          return preResult.fastPathDecision;
        }
        const wsLookup = new Map(req.workspaces.map((w) => [w.id, w]));
        decisionTopWorkspaces = preResult.topWorkspaceIds
          .map((id) => wsLookup.get(id))
          .filter((w): w is WorkspaceProfile => Boolean(w));
      } catch {
        // 预路由失败或超时时静默降级到 Layer 2 LLM，保障主路由可用性
      }
    }

    // Layer 1: 装配工作区画像与 Top-K 活跃状态卡（优先保留正文中明确提及及预路由命中的工作区，避免大列表截断丢单）
    const prioritizedWorkspaces = [...signals.mentionedWorkspaces, ...decisionTopWorkspaces];
    const candidateWorkspaces = signals.explicitWorkspace
      ? [signals.explicitWorkspace]
      : selectCandidateWorkspaces(
          req.workspaces,
          prioritizedWorkspaces,
          this.config.routing.maxWorkspacesInPrompt,
        );

    const scopedSessions = signals.explicitWorkspace
      ? activeSessions.filter((s) => s.workspaceId === signals.explicitWorkspace!.id)
      : activeSessions;

    const prioritizedWorkspaceIds =
      prioritizedWorkspaces.length > 0
        ? new Set(prioritizedWorkspaces.map((w) => w.id))
        : undefined;

    const promptSessions = selectPromptSessions(
      scopedSessions,
      this.config.routing.maxSessionsPerWorkspace,
      this.config.routing.maxTotalSessionsInPrompt,
      prioritizedWorkspaceIds,
    );

    // Layer 2: LLM 结构化路由决策
    const buildSystem = this.promptHooks?.buildSystemPrompt ?? buildRoutingSystemPrompt;
    const buildUser = this.promptHooks?.buildUserPrompt ?? buildRoutingUserPrompt;
    const rawLlm = await this.llmClient.completeJson(
      buildSystem(),
      buildUser({
        userPrompt: signals.cleanedPrompt,
        workspaces: candidateWorkspaces,
        sessions: promptSessions,
        hintWorkspaceId: signals.explicitWorkspace?.id ?? null,
        forceNew: signals.forceNew,
        now,
      }),
    );

    const parsed = LlmRoutingOutputSchema.safeParse(rawLlm);
    if (!parsed.success) {
      throw new Error(`路由模型输出格式不符合规范: ${parsed.error.message}`);
    }
    const llmOut = parsed.data;

    // 校验防幻觉：确认 workspaceId 和 sessionId 真实存在
    const wsMap = new Map(req.workspaces.map((w) => [w.id, w]));
    const sessMap = new Map(activeSessions.map((s) => [s.id.toLowerCase(), s]));

    let resolvedWs = signals.explicitWorkspace
      ? signals.explicitWorkspace
      : llmOut.workspaceId
        ? wsMap.get(llmOut.workspaceId) ?? null
        : null;

    let resolvedSession =
      !signals.forceNew && llmOut.action === 'reuse' && llmOut.sessionId
        ? sessMap.get(llmOut.sessionId.toLowerCase()) ?? null
        : null;

    // 如果选中的 session 属于另一个 workspace，以 session 所属 workspace 为准防不一致
    if (resolvedSession && resolvedWs && resolvedSession.workspaceId !== resolvedWs.id) {
      resolvedSession = null;
    }

    const effectiveLlmOut = {
      ...llmOut,
      workspaceId: resolvedWs?.id ?? null,
      action: signals.forceNew
        ? ('new' as const)
        : llmOut.action === 'reuse' && !resolvedSession
          ? ('new' as const)
          : llmOut.action,
      sessionId: resolvedSession?.id ?? null,
    };

    const uniqueMentionedWorkspaceId =
      signals.mentionedWorkspaces.length === 1 ? signals.mentionedWorkspaces[0]!.id : null;

    const conf = computeConfidence({
      llmOutput: effectiveLlmOut,
      targetSession: resolvedSession,
      hasDeicticReference: signals.hasDeicticReference,
      uniqueMentionedWorkspaceId,
      staleSessionDays: this.config.routing.staleSessionDays,
      now,
    });

    // 判断是否需要 carry_over 防腐化
    let finalAction: 'reuse' | 'new' | 'carry_over' | 'clarify' = effectiveLlmOut.action;
    let finalSessionId = resolvedSession?.id ?? null;
    let sourceSessionId: string | null = null;

    if (
      finalAction === 'reuse' &&
      resolvedSession &&
      resolvedSession.turnCount >= this.config.routing.carryOverTurnLimit
    ) {
      finalAction = 'carry_over';
      finalSessionId = null;
      sourceSessionId = resolvedSession.id;
    }

    const needsClarification =
      !resolvedWs ||
      finalAction === 'clarify' ||
      conf.score < this.config.routing.autoExecuteThreshold;

    if (needsClarification) {
      finalAction = 'clarify';
    }

    const runnerUpWs = llmOut.runnerUp?.workspaceId
      ? wsMap.get(llmOut.runnerUp.workspaceId) ?? null
      : null;
    const runnerUpSession = llmOut.runnerUp?.sessionId
      ? sessMap.get(llmOut.runnerUp.sessionId.toLowerCase()) ?? null
      : null;

    const primaryActionForCandidate: 'reuse' | 'new' | 'carry_over' =
      finalAction === 'clarify'
        ? resolvedSession
          ? 'reuse'
          : 'new'
        : finalAction;

    const candidates = buildCandidates({
      primaryWs: resolvedWs,
      primaryAction: primaryActionForCandidate,
      primarySession: resolvedSession,
      runnerUpWs,
      runnerUpSession,
      workspaces: req.workspaces,
    });

    return {
      workspaceId: resolvedWs?.id ?? null,
      action: finalAction,
      sessionId: finalAction === 'reuse' ? finalSessionId : null,
      sourceSessionId,
      confidence: conf.score,
      confidenceBreakdown: conf.breakdown,
      reason: llmOut.reason,
      suggestedTitle: llmOut.suggestedTitle || deriveShortTitle(signals.cleanedPrompt),
      needsClarification,
      candidates,
      cleanedPrompt: signals.cleanedPrompt,
      source: 'llm',
    };
  }
}
