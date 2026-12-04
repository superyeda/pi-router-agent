import fs from 'node:fs';
import { AdapterRegistry, createAdapterRegistry } from '../adapters/registry.js';
import type { AgentAdapter, AgentRunResult, AgentStreamCallbacks } from '../adapters/types.js';
import { type AppConfig, loadConfig, normalizeWorkspacePath, saveConfig } from '../config/config.js';
import { scanWorkspaces } from '../discovery/workspace-scanner.js';
import { generateSessionCardUpdate } from '../router/card-updater.js';
import { createDecisionClientFromConfig } from '../router/decision-client.js';
import { createRouterLlmClient, type RouterLlmClient } from '../router/llm-client.js';
import { RouterEngine } from '../router/router-engine.js';
import type { RoutingCandidate, RoutingDecision } from '../router/types.js';
import type { AuditRepo } from '../store/audit-repo.js';
import type { RouterMetricsRepo } from '../store/router-metrics-repo.js';
import type { SessionCard, SessionRepo } from '../store/session-repo.js';
import type { WorkspaceProfile, WorkspaceRepo } from '../store/workspace-repo.js';

export type ClarifyHandler = (
  decision: RoutingDecision,
  workspaces: WorkspaceProfile[],
  sessions: SessionCard[],
) => Promise<RoutingCandidate | null>;

export interface DispatchOptions {
  dryRun?: boolean;
  forceRefreshWorkspaces?: boolean;
  verbose?: boolean;
  clarify?: ClarifyHandler;
  onDecision?: (
    decision: RoutingDecision,
    resolvedSession: SessionCard | null,
    workspace: WorkspaceProfile,
  ) => void;
  streamCallbacks?: AgentStreamCallbacks;
}

export interface PlannedDispatch {
  rawPrompt: string;
  decision: RoutingDecision;
  workspace: WorkspaceProfile;
  session: SessionCard;
  effectivePrompt: string;
  isNewSession: boolean;
  clarified: boolean;
  latencyMs: number;
}

export interface DispatchOutcome {
  decision: RoutingDecision;
  workspace: WorkspaceProfile | null;
  session: SessionCard | null;
  runResult: AgentRunResult | null;
  clarified: boolean;
  cancelled: boolean;
  latencyMs: number;
}

export function buildCarryOverPrompt(source: SessionCard, newPrompt: string): string {
  const modulesLine =
    source.touchedModules.length > 0
      ? `涉及模块: ${source.touchedModules.join(', ')}`
      : '';
  const summarySection = [
    `[前情摘要（延续自已归档会话 #${source.id}: ${source.title}）]`,
    source.summary || '（无历史摘要）',
    modulesLine,
  ]
    .filter(Boolean)
    .join('\n');

  const trimmedPrompt = newPrompt.trim();
  const cmdMatch = /^(\/[a-zA-Z0-9:_-]+)(?:\s+([\s\S]*))?$/.exec(trimmedPrompt);
  if (cmdMatch?.[1]) {
    const cmdLine = cmdMatch[2]?.trim() ? `${cmdMatch[1]} ${cmdMatch[2].trim()}` : cmdMatch[1];
    return `${cmdLine}\n\n${summarySection}`;
  }

  return [
    summarySection,
    '',
    '[本轮需求]',
    newPrompt,
  ].join('\n');
}

export class RouterDispatcher {
  private engine!: RouterEngine;
  private cardClient!: RouterLlmClient;
  private registry: AdapterRegistry | null = null;
  private singleAdapter: AgentAdapter | null = null;
  routerModelLabel = '';

  constructor(
    private readonly config: AppConfig,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly sessionRepo: SessionRepo,
    private readonly auditRepo: AuditRepo,
    llmClient: RouterLlmClient,
    adapterOrRegistry: AgentAdapter | AdapterRegistry,
    private readonly metrics?: RouterMetricsRepo,
    private readonly configPath?: string,
  ) {
    if (adapterOrRegistry instanceof AdapterRegistry) {
      this.registry = adapterOrRegistry;
    } else {
      this.singleAdapter = adapterOrRegistry;
    }
    this.initClients(llmClient);
  }

  private initClients(llmClient: RouterLlmClient): void {
    const rawDecisionClient = createDecisionClientFromConfig(this.config);
    const trackedDecision = rawDecisionClient
      ? (this.metrics?.trackDecision(rawDecisionClient) ?? rawDecisionClient)
      : undefined;
    this.routerModelLabel = trackedDecision
      ? `hybrid(${trackedDecision.label} + ${llmClient.label})`
      : llmClient.label;
    this.engine = new RouterEngine(
      this.config,
      this.metrics?.track(llmClient, 'routing') ?? llmClient,
      undefined,
      trackedDecision,
    );
    this.cardClient = this.metrics?.track(llmClient, 'session_card') ?? llmClient;
  }

  reloadConfig(
    nextConfig: AppConfig,
    nextLlmClient?: RouterLlmClient,
    nextRegistry?: AdapterRegistry,
  ): void {
    Object.assign(this.config, nextConfig);
    if (this.registry) {
      if (nextRegistry) {
        this.registry = nextRegistry;
      } else {
        const prev = this.registry;
        this.registry = createAdapterRegistry(this.config);
        void prev.disposeAll();
      }
    }
    const llm = nextLlmClient ?? createRouterLlmClient(this.config);
    this.initClients(llm);
  }

  private resolveWorkspaceAdapter(workspaceId: string): AgentAdapter {
    if (this.registry) {
      return this.registry.getForWorkspace(workspaceId);
    }
    return this.singleAdapter!;
  }

  private resolveSessionAdapter(session: SessionCard): AgentAdapter {
    if (this.registry) {
      return this.registry.get(session.adapter);
    }
    return this.singleAdapter!;
  }

  private syncWorkspacesFromDisk(): void {
    if (!this.configPath || process.env.ROUTER_WORKSPACES) return;
    if (!fs.existsSync(this.configPath)) return;
    try {
      const latest = loadConfig(this.configPath);
      this.config.workspaces = [...latest.workspaces];
    } catch {
      // 忽略短暂写入竞态或不可读情况，保留内存配置
    }
  }

  refreshWorkspaces(force = false): WorkspaceProfile[] {
    if (force) {
      this.syncWorkspacesFromDisk();
    }
    return scanWorkspaces(this.config, this.workspaceRepo, { force });
  }

  addWorkspaces(rawPaths: string[]): {
    added: WorkspaceProfile[];
    skipped: string[];
    workspaces: WorkspaceProfile[];
  } {
    this.syncWorkspacesFromDisk();

    const normalizedExisting = new Set(
      this.config.workspaces.map((p) => normalizeWorkspacePath(p)),
    );
    const addedPaths: string[] = [];
    const skipped: string[] = [];

    for (const raw of rawPaths) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const absPath = normalizeWorkspacePath(trimmed);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
        throw new Error(`工作区目录不存在或不是有效文件夹: ${absPath}`);
      }
      if (normalizedExisting.has(absPath)) {
        skipped.push(absPath);
        continue;
      }
      normalizedExisting.add(absPath);
      this.config.workspaces.push(absPath);
      addedPaths.push(absPath);
    }

    if (addedPaths.length > 0 && this.configPath) {
      saveConfig(this.config, this.configPath);
    }

    const workspaces = scanWorkspaces(this.config, this.workspaceRepo, { force: true });
    const addedPathSet = new Set(addedPaths);
    const added = workspaces.filter((ws) => addedPathSet.has(ws.path));
    return { added, skipped, workspaces };
  }

  removeWorkspace(idOrPath: string): {
    removed: WorkspaceProfile | null;
    workspaces: WorkspaceProfile[];
  } {
    this.syncWorkspacesFromDisk();
    const trimmed = idOrPath.trim();
    if (!trimmed) {
      return { removed: null, workspaces: this.workspaceRepo.listAll() };
    }

    const absInput = normalizeWorkspacePath(trimmed);
    const found =
      this.workspaceRepo.getById(trimmed) ?? this.workspaceRepo.getByPath(absInput);

    const targetPath = found
      ? normalizeWorkspacePath(found.path)
      : this.config.workspaces.some((p) => normalizeWorkspacePath(p) === absInput)
        ? absInput
        : null;

    if (!targetPath) {
      return { removed: null, workspaces: this.workspaceRepo.listAll() };
    }

    const prevCount = this.config.workspaces.length;
    this.config.workspaces = this.config.workspaces.filter(
      (p) => normalizeWorkspacePath(p) !== targetPath,
    );
    const changed = this.config.workspaces.length !== prevCount;

    if (changed && this.configPath) {
      saveConfig(this.config, this.configPath);
    }

    const workspaces = scanWorkspaces(this.config, this.workspaceRepo, { force: true });
    return { removed: found, workspaces };
  }

  /**
   * 仅执行路由规划、歧义收敛与 Session 定位/创建，不阻塞执行下游 CLI。
   * 供并发 JobManager 与同步 dispatch 共用。
   */
  async plan(
    rawPrompt: string,
    options?: Pick<DispatchOptions, 'dryRun' | 'forceRefreshWorkspaces' | 'clarify'>,
  ): Promise<
    | { status: 'planned'; plan: PlannedDispatch }
    | { status: 'cancelled'; decision: RoutingDecision; latencyMs: number }
    | {
        status: 'dry_run_clarify';
        decision: RoutingDecision;
        workspace: WorkspaceProfile | null;
        latencyMs: number;
      }
  > {
    const startMs = Date.now();
    const workspaces = this.refreshWorkspaces(options?.forceRefreshWorkspaces ?? false);
    const activeSessions = this.sessionRepo.listActive({ limit: 50 });

    const decision = await this.engine.route({
      prompt: rawPrompt,
      workspaces,
      sessions: activeSessions,
    });
    const latencyMs = Date.now() - startMs;

    let chosenWorkspaceId = decision.workspaceId;
    let chosenAction: 'reuse' | 'new' | 'carry_over' =
      decision.action === 'clarify' ? 'new' : decision.action;
    let chosenSessionId = decision.sessionId;
    let chosenSourceSessionId = decision.sourceSessionId;
    let clarified = false;

    if (decision.needsClarification) {
      if (options?.dryRun) {
        return {
          status: 'dry_run_clarify',
          decision,
          workspace: chosenWorkspaceId ? this.workspaceRepo.getById(chosenWorkspaceId) : null,
          latencyMs,
        };
      }
      if (!options?.clarify) {
        throw new Error(
          `路由存在歧义（置信度 ${decision.confidence}，原因：${decision.reason}），请使用 @项目名 或 #sXX 明确指定。`,
        );
      }
      const picked = await options.clarify(decision, workspaces, activeSessions);
      if (!picked) {
        return { status: 'cancelled', decision, latencyMs };
      }
      clarified = true;
      chosenWorkspaceId = picked.workspaceId;
      chosenAction = picked.action;
      if (picked.action === 'carry_over') {
        chosenSourceSessionId = picked.sessionId;
        chosenSessionId = null;
      } else {
        chosenSessionId = picked.sessionId;
        chosenSourceSessionId = null;
      }
    }

    if (!chosenWorkspaceId) {
      throw new Error('未能确定目标工作区，操作已中止。');
    }

    const workspace = this.workspaceRepo.getById(chosenWorkspaceId);
    if (!workspace) {
      throw new Error(`找不到目标工作区: ${chosenWorkspaceId}`);
    }

    const finalDecision: RoutingDecision = {
      ...decision,
      workspaceId: workspace.id,
      action: chosenAction,
      sessionId: chosenSessionId,
      sourceSessionId: chosenSourceSessionId,
      needsClarification: false,
    };

    const prepared = this.prepareSession(finalDecision, workspace, options?.dryRun ?? false);

    return {
      status: 'planned',
      plan: {
        rawPrompt,
        decision: finalDecision,
        workspace,
        session: prepared.session,
        effectivePrompt: prepared.effectivePrompt,
        isNewSession: prepared.isNewSession,
        clarified,
        latencyMs,
      },
    };
  }

  planForTarget(
    rawPrompt: string,
    target: { workspaceId: string; action: 'reuse' | 'new' | 'carry_over'; sessionId: string | null },
  ): PlannedDispatch {
    const workspace = this.workspaceRepo.getById(target.workspaceId);
    if (!workspace) {
      throw new Error(`找不到目标工作区: ${target.workspaceId}`);
    }

    const decision: RoutingDecision = {
      workspaceId: workspace.id,
      action: target.action,
      sessionId: target.action === 'reuse' ? target.sessionId : null,
      sourceSessionId: target.action === 'carry_over' ? target.sessionId : null,
      confidence: 1,
      confidenceBreakdown: 'manual_fix=1.00',
      reason: '人工纠偏指定',
      suggestedTitle: rawPrompt.replace(/\s+/g, ' ').trim().slice(0, 16) || '新任务',
      needsClarification: false,
      candidates: [],
      cleanedPrompt: rawPrompt.trim(),
      source: 'explicit',
    };

    const prepared = this.prepareSession(decision, workspace, false);
    return {
      rawPrompt,
      decision,
      workspace,
      session: prepared.session,
      effectivePrompt: prepared.effectivePrompt,
      isNewSession: prepared.isNewSession,
      clarified: true,
      latencyMs: 0,
    };
  }

  /**
   * 执行已经规划好的派发任务（带 Per-Session 原子锁与状态卡刷新）。
   */
  async executePlanned(
    plan: PlannedDispatch,
    options?: Pick<DispatchOptions, 'onDecision' | 'streamCallbacks'>,
  ): Promise<DispatchOutcome> {
    const locked = this.sessionRepo.acquireLock(plan.session.id);
    if (!locked) {
      throw new Error(
        `Session #${plan.session.id} (${plan.session.title}) 正在运行中，请稍候或使用 #new 开启新会话。`,
      );
    }

    options?.onDecision?.(plan.decision, plan.session, plan.workspace);

    this.auditRepo.record({
      prompt: plan.rawPrompt,
      workspaceId: plan.workspace.id,
      action: plan.decision.action,
      sessionId: plan.session.id,
      confidence: plan.decision.confidence,
      reason: plan.decision.reason,
      clarified: plan.clarified,
      latencyMs: plan.latencyMs,
      source: plan.decision.source,
    });

    try {
      const adapter = this.resolveSessionAdapter(plan.session);
      const isNewSession = plan.isNewSession || plan.session.turnCount === 0;
      const runResult = await adapter.run(
        {
          cwd: plan.workspace.path,
          externalSessionId: plan.session.externalSessionId,
          prompt: plan.effectivePrompt,
          title: isNewSession ? plan.session.title : undefined,
          isNewSession,
        },
        options?.streamCallbacks,
      );

      if (
        runResult.externalSessionId &&
        runResult.externalSessionId !== plan.session.externalSessionId
      ) {
        this.sessionRepo.updateExternalSessionId(plan.session.id, runResult.externalSessionId);
        plan.session.externalSessionId = runResult.externalSessionId;
      }

      const latestCard = this.sessionRepo.getById(plan.session.id) ?? plan.session;
      const patch = await generateSessionCardUpdate(this.cardClient, {
        session: latestCard,
        userPrompt: plan.decision.cleanedPrompt,
        assistantReply: runResult.assistantReply,
        observedFiles: runResult.observedFiles,
      });

      const updatedSession = this.sessionRepo.updateCard(plan.session.id, {
        title: patch.title,
        summary: patch.summary,
        status: patch.status,
        touchedModules: patch.touchedModules,
        incrementTurn: true,
      });

      return {
        decision: plan.decision,
        workspace: plan.workspace,
        session: updatedSession,
        runResult,
        clarified: plan.clarified,
        cancelled: false,
        latencyMs: plan.latencyMs,
      };
    } finally {
      this.sessionRepo.releaseLock(plan.session.id);
    }
  }

  async dispatch(rawPrompt: string, options?: DispatchOptions): Promise<DispatchOutcome> {
    const planned = await this.plan(rawPrompt, options);

    if (planned.status === 'cancelled') {
      return {
        decision: planned.decision,
        workspace: null,
        session: null,
        runResult: null,
        clarified: true,
        cancelled: true,
        latencyMs: planned.latencyMs,
      };
    }

    if (planned.status === 'dry_run_clarify') {
      return {
        decision: planned.decision,
        workspace: planned.workspace,
        session: null,
        runResult: null,
        clarified: false,
        cancelled: false,
        latencyMs: planned.latencyMs,
      };
    }

    if (options?.dryRun) {
      options.onDecision?.(
        planned.plan.decision,
        planned.plan.isNewSession ? null : planned.plan.session,
        planned.plan.workspace,
      );
      return {
        decision: planned.plan.decision,
        workspace: planned.plan.workspace,
        session: planned.plan.isNewSession ? null : planned.plan.session,
        runResult: null,
        clarified: planned.plan.clarified,
        cancelled: false,
        latencyMs: planned.plan.latencyMs,
      };
    }

    return this.executePlanned(planned.plan, options);
  }

  async executeOnTarget(
    rawPrompt: string,
    target: { workspaceId: string; action: 'reuse' | 'new' | 'carry_over'; sessionId: string | null },
    options?: Pick<DispatchOptions, 'onDecision' | 'streamCallbacks'>,
  ): Promise<DispatchOutcome> {
    const plan = this.planForTarget(rawPrompt, target);
    return this.executePlanned(plan, options);
  }

  private prepareSession(
    decision: RoutingDecision,
    workspace: WorkspaceProfile,
    dryRun: boolean,
  ): { session: SessionCard; effectivePrompt: string; isNewSession: boolean } {
    if (decision.action === 'reuse' && decision.sessionId) {
      const existing = this.sessionRepo.getById(decision.sessionId);
      if (!existing) {
        throw new Error(`目标 Session 不存在: ${decision.sessionId}`);
      }
      return { session: existing, effectivePrompt: decision.cleanedPrompt, isNewSession: false };
    }

    const defaultAdapterName = this.resolveWorkspaceAdapter(workspace.id).name;

    if (decision.action === 'carry_over' && decision.sourceSessionId) {
      const source = this.sessionRepo.getById(decision.sourceSessionId);
      const effectivePrompt = source
        ? buildCarryOverPrompt(source, decision.cleanedPrompt)
        : decision.cleanedPrompt;
      if (dryRun) {
        const placeholder: SessionCard = source ?? {
          id: 'new',
          seq: 0,
          externalSessionId: 'dry-run',
          adapter: defaultAdapterName,
          workspaceId: workspace.id,
          title: decision.suggestedTitle,
          summary: '',
          touchedModules: [],
          status: 'active',
          runState: 'idle',
          turnCount: 0,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        return { session: placeholder, effectivePrompt, isNewSession: true };
      }
      if (source) this.sessionRepo.archive(source.id);
      const created = this.sessionRepo.create({
        workspaceId: workspace.id,
        title: decision.suggestedTitle,
        summary: source?.summary ?? '',
        touchedModules: source?.touchedModules ?? [],
        adapter: defaultAdapterName,
      });
      return { session: created, effectivePrompt, isNewSession: true };
    }

    if (dryRun) {
      return {
        session: {
          id: 'new',
          seq: 0,
          externalSessionId: 'dry-run',
          adapter: defaultAdapterName,
          workspaceId: workspace.id,
          title: decision.suggestedTitle,
          summary: '',
          touchedModules: [],
          status: 'active',
          runState: 'idle',
          turnCount: 0,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        },
        effectivePrompt: decision.cleanedPrompt,
        isNewSession: true,
      };
    }

    const created = this.sessionRepo.create({
      workspaceId: workspace.id,
      title: decision.suggestedTitle,
      adapter: defaultAdapterName,
    });
    return { session: created, effectivePrompt: decision.cleanedPrompt, isNewSession: true };
  }
}
