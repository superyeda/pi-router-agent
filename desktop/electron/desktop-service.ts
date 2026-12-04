import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AgentAdapterName,
  type AppConfig,
  buildPiAttachArgs,
  createDecisionClientFromConfig,
  createRouterLlmClient,
  describeRouterLlmResolution,
  detectInstalledAgents,
  discoverGitReposInDir,
  getConfigPath,
  getDbPath,
  getEnvFilePath,
  JobManager,
  type JobRecord,
  KNOWN_SECRET_ENV_KEYS,
  loadConfig,
  type PiBashResult,
  type PiCommandInfo,
  type PiExtensionUiResponse,
  type PiModelInfo,
  type PlannedDispatch,
  probeDecisionClient,
  probeRouterLlm,
  readSecretEnvStatus,
  type RoutingCandidate,
  type RouterRuntime,
  saveConfig,
  saveSecretEnvVars,
  type SessionCard,
  type WorkspaceProfile,
} from 'pi-router-agent/core';
import type {
  DesktopEvent,
  DoctorReport,
  FixTargetRequest,
  InitialSnapshot,
  JobRoutingMeta,
  LiveJobState,
  ParsedJobLog,
  PendingClarification,
  PiApplyCompletionResult,
  PiAutocompleteItem,
  PiAutocompleteResult,
  PiSendInputResult,
  PiSessionSnapshot,
  ResolveClarificationRequest,
  SaveSettingsRequest,
  SettingsSnapshot,
  SubmitPromptRequest,
  SubmitPromptResponse,
  TestConnectionRequest,
  TestConnectionResult,
  TestDecisionConnectionRequest,
  ToolStep,
  WorkspaceFileSuggestion,
} from '../shared/ipc-types.js';
import { EmbeddedTerminalManager } from './embedded-terminal-manager.js';
import { readAndParseJobLog } from './log-parser.js';
import { PiSessionBridge } from './pi-session-bridge.js';
import { detectPreferredTerminal, launchTerminalAttach } from './terminal-launcher.js';

interface PendingClarificationEntry {
  item: PendingClarification;
  resolve: (candidate: RoutingCandidate | null) => void;
}

export interface DesktopServiceHooks {
  onEvent: (event: DesktopEvent) => void;
  onNotify?: (payload: {
    title: string;
    body: string;
    sessionId?: string;
    kind: 'clarify' | 'completed' | 'failed';
  }) => void;
  onShortcutChanged?: (shortcut: string) => void;
}

export interface DesktopServiceOptions {
  quickLaunchShortcut?: string;
  dbPath?: string;
  configPath?: string;
  logsDir?: string;
  enableExternalDbWatch?: boolean;
}

/**
 * 桌面端业务服务层：
 * - 复用 RouterRuntime 与 JobManager，负责流式事件聚合、异步歧义确认、日志解析与外部 CLI 同步；
 * - 彻底与 Electron BrowserWindow 解耦，便于单元测试。
 */
export class RouterDesktopService {
  private readonly jobManager: JobManager;
  private readonly liveJobs = new Map<string, LiveJobState>();
  private readonly pendingPlanMeta = new WeakMap<PlannedDispatch, JobRoutingMeta>();
  private readonly pendingClarifications = new Map<string, PendingClarificationEntry>();
  private routingInFlight = 0;
  private dbWatcher: fs.FSWatcher | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressWatchUntil = 0;
  private quickLaunchShortcut: string;
  private readonly dbPath: string;
  private readonly configPath: string;
  private readonly envPath: string;
  private readonly unsubscribeMetrics: () => void;
  private readonly piBridge: PiSessionBridge;
  private readonly terminalManager: EmbeddedTerminalManager;

  constructor(
    private readonly runtime: RouterRuntime,
    private readonly hooks: DesktopServiceHooks,
    options?: DesktopServiceOptions,
  ) {
    this.quickLaunchShortcut =
      options?.quickLaunchShortcut ??
      runtime.config.desktop?.quickLaunchShortcut ??
      'CommandOrControl+Shift+R';
    this.dbPath = options?.dbPath ?? getDbPath();
    this.configPath = options?.configPath ?? runtime.configPath ?? getConfigPath();
    this.envPath = getEnvFilePath(path.dirname(this.configPath));

    // 清理异常退出残留锁
    this.runtime.sessionRepo.resetStaleLocks();

    this.piBridge = new PiSessionBridge(
      this.runtime,
      (event) => this.emit(event),
      () => {
        this.markSelfWrite();
        this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
      },
    );
    this.terminalManager = new EmbeddedTerminalManager((event) => this.emit(event));

    this.jobManager = new JobManager(
      this.runtime.dispatcher,
      this.runtime.jobRepo,
      {
        onQueued: (job, plan, depth) => {
          this.markSelfWrite();
          const live = this.ensureLiveJob(job, plan, 'queued', depth);
          this.emit({ type: 'job:queued', payload: { job, live } });
        },
        onStarted: (job, plan) => {
          this.markSelfWrite();
          const live = this.ensureLiveJob(job, plan, 'running');
          live.status = 'running';
          live.queueDepth = undefined;
          this.emit({ type: 'job:started', payload: { job, live } });
        },
        onToolStart: (job, toolName, summary) => {
          const live = this.liveJobs.get(job.id);
          const step: ToolStep = {
            id: `${job.id}-tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            toolName,
            summary,
            status: 'running',
            startedAt: new Date().toISOString(),
          };
          if (live) {
            live.tools.push(step);
          }
          this.emit({ type: 'job:tool_start', payload: { jobId: job.id, step } });
        },
        onToolEnd: (job, toolName, isError, durationMs) => {
          const live = this.liveJobs.get(job.id);
          if (live) {
            for (let i = live.tools.length - 1; i >= 0; i -= 1) {
              const step = live.tools[i]!;
              if (step.toolName === toolName && step.status === 'running') {
                step.status = isError ? 'error' : 'done';
                step.durationMs = durationMs;
                break;
              }
            }
          }
          this.emit({
            type: 'job:tool_end',
            payload: { jobId: job.id, toolName, isError, durationMs },
          });
        },
        onTextDelta: (job, delta) => {
          const live = this.liveJobs.get(job.id);
          if (live) {
            live.output += delta;
          }
          this.emit({ type: 'job:text_delta', payload: { jobId: job.id, delta } });
        },
        onCompleted: (job, outcome, durationMs) => {
          this.markSelfWrite();
          const reply = outcome.runResult?.assistantReply ?? '';
          const live = this.liveJobs.get(job.id);
          if (live) {
            live.status = 'completed';
            live.durationMs = durationMs;
            if (reply && !live.output.trim()) {
              live.output = reply;
            }
          }
          const updatedJob = this.runtime.jobRepo.getById(job.id) ?? {
            ...job,
            status: 'completed' as const,
            replyPreview: reply.replace(/\s+/g, ' ').trim().slice(0, 400),
            finishedAt: new Date().toISOString(),
          };
          this.emit({
            type: 'job:completed',
            payload: {
              job: updatedJob,
              session: outcome.session,
              durationMs,
              reply,
            },
          });
          this.hooks.onNotify?.({
            kind: 'completed',
            title: `已完成 · ${job.workspaceId} #${job.sessionId}`,
            body: reply.replace(/\s+/g, ' ').trim().slice(0, 90) || '任务执行完成',
            sessionId: job.sessionId,
          });
        },
        onFailed: (job, errorMessage, durationMs) => {
          this.markSelfWrite();
          const live = this.liveJobs.get(job.id);
          if (live) {
            live.status = 'failed';
            live.errorMessage = errorMessage;
            live.durationMs = durationMs;
          }
          const updatedJob = this.runtime.jobRepo.getById(job.id) ?? {
            ...job,
            status: 'failed' as const,
            errorMessage,
            finishedAt: new Date().toISOString(),
          };
          this.emit({
            type: 'job:failed',
            payload: { job: updatedJob, errorMessage, durationMs },
          });
          this.hooks.onNotify?.({
            kind: 'failed',
            title: `执行失败 · ${job.workspaceId} #${job.sessionId}`,
            body: errorMessage.slice(0, 100),
            sessionId: job.sessionId,
          });
        },
        onStatsChanged: (stats) => {
          this.emit({ type: 'stats:changed', payload: stats });
        },
      },
      options?.logsDir,
    );

    this.unsubscribeMetrics = this.runtime.routerMetricsRepo.subscribe(() => {
      this.emit({ type: 'routing:metrics', payload: this.runtime.routerMetricsRepo.summarize() });
    });

    // 首次启动做一次工作区缓存刷新
    try {
      this.runtime.dispatcher.refreshWorkspaces(false);
    } catch {
      // 允许无工作区时正常打开桌面界面并提示用户检查配置
    }

    if (options?.enableExternalDbWatch !== false && this.dbPath !== ':memory:') {
      this.startExternalDbWatcher();
    }
  }

  getSnapshot(includeArchived = true): InitialSnapshot {
    const workspaces = this.runtime.workspaceRepo.listAll();
    const sessions = this.runtime.sessionRepo.listActive({
      includeArchived,
      limit: 100,
    });
    const jobs = this.runtime.jobRepo.listRecent(60, { includeArchived: false });
    const auditLogs = this.runtime.auditRepo.listRecent(80);

    const liveJobsRecord: Record<string, LiveJobState> = {};
    for (const [id, state] of this.liveJobs.entries()) {
      liveJobsRecord[id] = state;
    }

    const defaultAgent: AgentAdapterName = this.runtime.config.agent?.default ?? 'pi';
    const routerResolution = describeRouterLlmResolution(this.runtime.config);

    return {
      workspaces,
      sessions,
      jobs,
      auditLogs,
      routerMetrics: this.runtime.routerMetricsRepo.summarize(),
      stats: this.jobManager.getStats(),
      liveJobs: liveJobsRecord,
      pendingClarifications: Array.from(this.pendingClarifications.values()).map((e) => e.item),
      routingInFlight: this.routingInFlight,
      quickLaunchShortcut: this.quickLaunchShortcut,
      carryOverTurnLimit: this.runtime.config.routing.carryOverTurnLimit,
      defaultAgent,
      routerModelLabel: this.runtime.dispatcher.routerModelLabel,
      needsSetup: workspaces.length === 0 || !routerResolution.ready,
    };
  }

  getStats() {
    return this.jobManager.getStats();
  }

  getPendingClarificationCount(): number {
    return this.pendingClarifications.size;
  }

  async waitForAll(): Promise<void> {
    await this.jobManager.waitForAll();
  }

  async submitPrompt(req: SubmitPromptRequest): Promise<SubmitPromptResponse> {
    const prompt = req.prompt.trim();
    if (!prompt) {
      return { accepted: false, error: '请输入需求内容' };
    }

    const sourceWindow = req.sourceWindow ?? 'main';

    if (req.dryRun) {
      this.routingInFlight += 1;
      this.emit({ type: 'routing:state', payload: { inFlight: this.routingInFlight } });
      try {
        const planned = await this.runtime.dispatcher.plan(prompt, {
          dryRun: true,
          forceRefreshWorkspaces: req.forceRefresh,
        });
        if (planned.status === 'dry_run_clarify') {
          return {
            accepted: true,
            dryRun: true,
            decision: planned.decision,
            workspace: planned.workspace,
            session: null,
          };
        }
        if (planned.status === 'planned') {
          return {
            accepted: true,
            dryRun: true,
            decision: planned.plan.decision,
            workspace: planned.plan.workspace,
            session: planned.plan.isNewSession ? null : planned.plan.session,
          };
        }
        return { accepted: false, dryRun: true, decision: planned.decision };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { accepted: false, dryRun: true, error: message };
      } finally {
        this.routingInFlight = Math.max(0, this.routingInFlight - 1);
        this.emit({ type: 'routing:state', payload: { inFlight: this.routingInFlight } });
      }
    }

    this.routingInFlight += 1;
    this.emit({ type: 'routing:state', payload: { inFlight: this.routingInFlight } });

    void (async () => {
      try {
        const planned = await this.runtime.dispatcher.plan(prompt, {
          forceRefreshWorkspaces: req.forceRefresh,
          clarify: (decision, workspaces) =>
            this.requestUserClarification(prompt, decision, workspaces, sourceWindow),
        });

        if (planned.status !== 'planned') {
          return;
        }

        const { plan } = planned;
        const routingMeta: JobRoutingMeta = {
          decision: plan.decision,
          clarified: plan.clarified,
          latencyMs: plan.latencyMs,
          isNewSession: plan.isNewSession,
        };
        this.pendingPlanMeta.set(plan, routingMeta);
        this.markSelfWrite();
        const { job } = this.jobManager.enqueue(plan);

        this.emit({
          type: 'routing:receipt',
          payload: {
            jobId: job.id,
            session: plan.session,
            workspace: plan.workspace,
            routing: routingMeta,
            sourceWindow,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.emit({
          type: 'routing:error',
          payload: { prompt, message, sourceWindow },
        });
      } finally {
        this.routingInFlight = Math.max(0, this.routingInFlight - 1);
        this.emit({ type: 'routing:state', payload: { inFlight: this.routingInFlight } });
      }
    })();

    return { accepted: true };
  }

  resolveClarification(req: ResolveClarificationRequest): { ok: boolean } {
    const entry = this.pendingClarifications.get(req.clarifyId);
    if (!entry) return { ok: false };
    this.pendingClarifications.delete(req.clarifyId);
    entry.resolve(req.candidate);
    this.emit({
      type: 'clarification:resolved',
      payload: { clarifyId: req.clarifyId, cancelled: req.candidate === null },
    });
    return { ok: true };
  }

  fixTarget(req: FixTargetRequest): { job: JobRecord; session: SessionCard } {
    this.markSelfWrite();
    if (req.auditLogId !== undefined) {
      this.runtime.auditRepo.markFixed(req.auditLogId, {
        workspaceId: req.target.workspaceId,
        action: req.target.action,
        sessionId: req.target.sessionId,
      });
    } else {
      const latest = this.runtime.auditRepo.getLatest();
      if (latest) {
        this.runtime.auditRepo.markFixed(latest.id, {
          workspaceId: req.target.workspaceId,
          action: req.target.action,
          sessionId: req.target.sessionId,
        });
      }
    }

    const plan = this.runtime.dispatcher.planForTarget(req.prompt, req.target);
    const routingMeta: JobRoutingMeta = {
      decision: plan.decision,
      clarified: true,
      latencyMs: 0,
      isNewSession: plan.isNewSession,
    };
    this.pendingPlanMeta.set(plan, routingMeta);
    const { job } = this.jobManager.enqueue(plan);
    this.emit({
      type: 'routing:receipt',
      payload: {
        jobId: job.id,
        session: plan.session,
        workspace: plan.workspace,
        routing: routingMeta,
        sourceWindow: 'main',
      },
    });

    return { job, session: plan.session };
  }

  getSessionJobs(sessionId: string): { jobs: JobRecord[]; logs: Record<string, ParsedJobLog> } {
    const jobs = this.runtime.jobRepo.listBySession(sessionId, 100);
    const logs: Record<string, ParsedJobLog> = {};
    for (const job of jobs) {
      const parsed = readAndParseJobLog(job.id, job.logPath, job.prompt);
      if (parsed) {
        logs[job.id] = parsed;
      }
    }
    return { jobs, logs };
  }

  getJobLog(jobId: string): ParsedJobLog | null {
    const job = this.runtime.jobRepo.getById(jobId);
    if (!job) return null;
    return readAndParseJobLog(job.id, job.logPath, job.prompt);
  }

  refreshWorkspaces(): WorkspaceProfile[] {
    this.markSelfWrite();
    const list = this.runtime.dispatcher.refreshWorkspaces(true);
    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return list;
  }

  addWorkspaces(paths: string[]): {
    added: WorkspaceProfile[];
    skipped: string[];
    workspaces: WorkspaceProfile[];
  } {
    this.markSelfWrite();
    const res = this.runtime.dispatcher.addWorkspaces(paths);
    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return res;
  }

  scanWorkspaceDir(parentDir: string) {
    return discoverGitReposInDir(parentDir, 2);
  }

  removeWorkspace(workspaceId: string): {
    ok: boolean;
    removedId?: string;
    workspaces: WorkspaceProfile[];
  } {
    this.markSelfWrite();
    const res = this.runtime.dispatcher.removeWorkspace(workspaceId);
    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return {
      ok: Boolean(res.removed),
      removedId: res.removed?.id,
      workspaces: res.workspaces,
    };
  }

  archiveSession(sessionId: string): { ok: boolean } {
    const existing = this.runtime.sessionRepo.getById(sessionId);
    if (!existing) return { ok: false };
    this.markSelfWrite();
    this.runtime.sessionRepo.archive(existing.id);
    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return { ok: true };
  }

  async attachSession(sessionId: string): Promise<{ ok: boolean; terminal: string }> {
    const session = this.runtime.sessionRepo.getById(sessionId);
    if (!session) {
      throw new Error(`未找到 Session: ${sessionId}`);
    }
    const ws = this.runtime.workspaceRepo.getById(session.workspaceId);
    if (!ws) {
      throw new Error(`找不到关联工作区: ${session.workspaceId}`);
    }

    const adapter = this.runtime.adapters?.get(session.adapter) ?? this.runtime.adapter;
    if (session.adapter === 'pi') {
      await this.piBridge.releaseExternalSession(session.externalSessionId);
    }
    const spec = adapter.buildAttachSpec
      ? adapter.buildAttachSpec(ws.path, session.externalSessionId, {
          isNewSession: session.turnCount === 0,
        })
      : {
          binary: this.runtime.config.pi.binary,
          args: buildPiAttachArgs(this.runtime.config.pi, session.externalSessionId),
          cwd: ws.path,
        };

    const { terminal } = await launchTerminalAttach({ spec });
    return { ok: true, terminal };
  }

  getPiCommands(workspaceId?: string): Promise<PiCommandInfo[]> {
    return this.piBridge.getCommands(workspaceId);
  }

  piConnectSession(sessionId: string): Promise<PiSessionSnapshot> {
    return this.piBridge.connect(sessionId);
  }

  piDisconnectSession(sessionId: string): { ok: boolean } {
    return this.piBridge.disconnect(sessionId);
  }

  piRefreshSession(sessionId: string): Promise<PiSessionSnapshot> {
    return this.piBridge.refresh(sessionId);
  }

  piSendInput(req: {
    sessionId: string;
    input: string;
    mode?: 'prompt' | 'steer' | 'followUp';
  }): Promise<PiSendInputResult> {
    return this.piBridge.sendInput(req);
  }

  piAbort(sessionId: string): Promise<{ ok: boolean }> {
    return this.piBridge.abort(sessionId);
  }

  piClearQueue(sessionId: string): Promise<{ steering: string[]; followUp: string[] }> {
    return this.piBridge.clearQueue(sessionId);
  }

  piSetModel(req: { sessionId: string; provider: string; modelId: string }): Promise<PiModelInfo> {
    return this.piBridge.setModel(req.sessionId, req.provider, req.modelId);
  }

  piSetThinkingLevel(req: { sessionId: string; level: string }): Promise<{ ok: boolean }> {
    return this.piBridge.setThinkingLevel(req.sessionId, req.level);
  }

  piCompact(req: { sessionId: string; customInstructions?: string }): Promise<{
    ok: boolean;
    summary?: string;
    skipped?: boolean;
    message?: string;
  }> {
    return this.piBridge.compact(req.sessionId, req.customInstructions);
  }

  piListFiles(req: {
    sessionId: string;
    query?: string;
    limit?: number;
  }): WorkspaceFileSuggestion[] {
    return this.piBridge.listWorkspaceFiles(req.sessionId, req.query, req.limit);
  }

  getSessionWorkspacePath(sessionId: string): string | undefined {
    return this.piBridge.getSessionWorkspacePath(sessionId);
  }

  formatPickedPiFiles(sessionId: string, absPaths: string[]): WorkspaceFileSuggestion[] {
    return this.piBridge.formatPickedPaths(sessionId, absPaths);
  }

  piAutocomplete(req: {
    sessionId: string;
    lines: string[];
    cursorLine: number;
    cursorCol: number;
    force?: boolean;
  }): Promise<PiAutocompleteResult | null> {
    return this.piBridge.getAutocompleteSuggestions(req);
  }

  piApplyCompletion(req: {
    sessionId: string;
    lines: string[];
    cursorLine: number;
    cursorCol: number;
    item: PiAutocompleteItem;
    prefix: string;
  }): Promise<PiApplyCompletionResult> {
    return this.piBridge.applyAutocompleteCompletion(req);
  }

  async terminalOpen(req: {
    sessionId: string;
    cols: number;
    rows: number;
  }): Promise<{ ok: boolean; replay?: string }> {
    const session = this.runtime.sessionRepo.getById(req.sessionId);
    if (!session) {
      throw new Error(`未找到 Session: ${req.sessionId}`);
    }
    const ws = this.runtime.workspaceRepo.getById(session.workspaceId);
    if (!ws) {
      throw new Error(`找不到关联工作区: ${session.workspaceId}`);
    }

    const adapter = this.runtime.adapters?.get(session.adapter) ?? this.runtime.adapter;
    if (session.adapter === 'pi') {
      await this.piBridge.releaseExternalSession(session.externalSessionId);
    }

    const spec = adapter.buildAttachSpec
      ? adapter.buildAttachSpec(ws.path, session.externalSessionId, {
          isNewSession: session.turnCount === 0,
        })
      : {
          binary: this.runtime.config.pi.binary,
          args: buildPiAttachArgs(this.runtime.config.pi, session.externalSessionId),
          cwd: ws.path,
        };

    return this.terminalManager.open({
      sessionId: session.id,
      spec,
      cols: req.cols,
      rows: req.rows,
    });
  }

  terminalWrite(req: { sessionId: string; data: string }): { ok: boolean } {
    return this.terminalManager.write(req.sessionId, req.data);
  }

  terminalResize(req: { sessionId: string; cols: number; rows: number }): { ok: boolean } {
    return this.terminalManager.resize(req.sessionId, req.cols, req.rows);
  }

  async terminalClose(sessionId: string): Promise<{ ok: boolean }> {
    return this.terminalManager.close(sessionId);
  }

  piRunBash(req: {
    sessionId: string;
    command: string;
    excludeFromContext?: boolean;
  }): Promise<PiBashResult> {
    return this.piBridge.runBash(req.sessionId, req.command, req.excludeFromContext);
  }

  piAbortBash(sessionId: string): Promise<{ ok: boolean }> {
    return this.piBridge.abortBash(sessionId);
  }

  piSetSessionName(req: { sessionId: string; name: string }): Promise<{ ok: boolean }> {
    return this.piBridge.setSessionName(req.sessionId, req.name);
  }

  piExportHtml(req: { sessionId: string; outputPath?: string }): Promise<{ path: string }> {
    return this.piBridge.exportHtml(req.sessionId, req.outputPath);
  }

  piRespondExtensionUi(req: {
    sessionId: string;
    response: PiExtensionUiResponse;
  }): { ok: boolean } {
    return this.piBridge.respondExtensionUi(req.sessionId, req.response);
  }

  async getSettings(): Promise<SettingsSnapshot> {
    const cfg = this.runtime.config;
    const detectedAgents = await detectInstalledAgents(cfg);
    const routerResolution = describeRouterLlmResolution(cfg);
    const secrets = readSecretEnvStatus(KNOWN_SECRET_ENV_KEYS, this.envPath);

    return {
      configPath: this.configPath,
      envPath: this.envPath,
      defaultAgent: cfg.agent.default,
      workspaceOverrides: { ...cfg.agent.workspaceOverrides },
      agents: {
        pi: {
          binary: cfg.pi.binary,
          model: cfg.pi.model ?? '',
          provider: cfg.pi.provider ?? '',
          thinking: cfg.pi.thinking ?? '',
          approveProjectResources: cfg.pi.approveProjectResources !== false,
        },
        claudeCode: {
          binary: cfg.agent.claudeCode.binary,
          model: cfg.agent.claudeCode.model ?? '',
          permissionMode: cfg.agent.claudeCode.permissionMode,
        },
        codex: {
          binary: cfg.agent.codex.binary,
          model: cfg.agent.codex.model ?? '',
          sandbox: cfg.agent.codex.sandbox ?? '',
        },
        antigravity: {
          binary: cfg.agent.antigravity.binary,
          model: cfg.agent.antigravity.model ?? '',
          mode: cfg.agent.antigravity.mode,
        },
        custom: {
          binary: cfg.agent.custom.binary,
          runArgs: [...cfg.agent.custom.runArgs],
          attachArgs: [...cfg.agent.custom.attachArgs],
        },
      },
      routerLlm: {
        provider: cfg.routerLlm.provider,
        model: cfg.routerLlm.model ?? '',
        baseUrl: cfg.routerLlm.baseUrl ?? '',
        thinking: cfg.routerLlm.thinking,
      },
      decisionPreRouter: {
        enabled: cfg.decisionPreRouter.enabled,
        model: cfg.decisionPreRouter.model,
        baseUrl: cfg.decisionPreRouter.baseUrl ?? '',
      },
      desktop: {
        quickLaunchShortcut: cfg.desktop?.quickLaunchShortcut ?? this.quickLaunchShortcut,
      },
      secrets,
      detectedAgents,
      routerResolution,
    };
  }

  async saveSettings(req: SaveSettingsRequest): Promise<SettingsSnapshot> {
    this.markSelfWrite();
    if (req.secrets && Object.keys(req.secrets).length > 0) {
      saveSecretEnvVars(req.secrets, this.envPath);
    }

    const base = fs.existsSync(this.configPath)
      ? loadConfig(this.configPath)
      : structuredClone(this.runtime.config);

    const next: AppConfig = structuredClone(base);

    if (req.defaultAgent) {
      next.agent.default = req.defaultAgent;
    }
    if (req.workspaceOverrides) {
      next.agent.workspaceOverrides = { ...req.workspaceOverrides };
    }

    if (req.agents?.pi) {
      if (req.agents.pi.binary !== undefined && req.agents.pi.binary.trim()) {
        next.pi.binary = req.agents.pi.binary.trim();
      }
      next.pi.model = req.agents.pi.model?.trim() || undefined;
      next.pi.provider = req.agents.pi.provider?.trim() || undefined;
      next.pi.thinking = (req.agents.pi.thinking?.trim() || undefined) as AppConfig['pi']['thinking'];
      if (req.agents.pi.approveProjectResources !== undefined) {
        next.pi.approveProjectResources = req.agents.pi.approveProjectResources;
      }
    }
    if (req.agents?.claudeCode) {
      if (req.agents.claudeCode.binary !== undefined && req.agents.claudeCode.binary.trim()) {
        next.agent.claudeCode.binary = req.agents.claudeCode.binary.trim();
      }
      next.agent.claudeCode.model = req.agents.claudeCode.model?.trim() || undefined;
      if (req.agents.claudeCode.permissionMode) {
        next.agent.claudeCode.permissionMode = req.agents.claudeCode
          .permissionMode as AppConfig['agent']['claudeCode']['permissionMode'];
      }
    }
    if (req.agents?.codex) {
      if (req.agents.codex.binary !== undefined && req.agents.codex.binary.trim()) {
        next.agent.codex.binary = req.agents.codex.binary.trim();
      }
      next.agent.codex.model = req.agents.codex.model?.trim() || undefined;
      next.agent.codex.sandbox = (req.agents.codex.sandbox?.trim() ||
        undefined) as AppConfig['agent']['codex']['sandbox'];
    }
    if (req.agents?.antigravity) {
      if (req.agents.antigravity.binary !== undefined && req.agents.antigravity.binary.trim()) {
        next.agent.antigravity.binary = req.agents.antigravity.binary.trim();
      }
      next.agent.antigravity.model = req.agents.antigravity.model?.trim() || undefined;
      if (req.agents.antigravity.mode) {
        next.agent.antigravity.mode = req.agents.antigravity
          .mode as AppConfig['agent']['antigravity']['mode'];
      }
    }
    if (req.agents?.custom) {
      next.agent.custom.binary = (req.agents.custom.binary ?? next.agent.custom.binary).trim();
      if (req.agents.custom.runArgs) {
        next.agent.custom.runArgs = req.agents.custom.runArgs;
      }
      if (req.agents.custom.attachArgs) {
        next.agent.custom.attachArgs = req.agents.custom.attachArgs;
      }
    }

    if (req.routerLlm) {
      if (req.routerLlm.provider) {
        next.routerLlm.provider = req.routerLlm.provider;
      }
      next.routerLlm.model = req.routerLlm.model?.trim() || undefined;
      next.routerLlm.baseUrl = req.routerLlm.baseUrl?.trim() || undefined;
      if (req.routerLlm.thinking) {
        next.routerLlm.thinking = req.routerLlm.thinking as AppConfig['routerLlm']['thinking'];
      }
    }

    if (req.decisionPreRouter) {
      if (req.decisionPreRouter.enabled !== undefined) {
        next.decisionPreRouter.enabled = req.decisionPreRouter.enabled;
      }
      if (req.decisionPreRouter.model?.trim()) {
        next.decisionPreRouter.model = req.decisionPreRouter.model.trim();
      }
      next.decisionPreRouter.baseUrl = req.decisionPreRouter.baseUrl?.trim() || undefined;
    }

    if (req.desktop?.quickLaunchShortcut?.trim()) {
      const nextShortcut = req.desktop.quickLaunchShortcut.trim();
      next.desktop.quickLaunchShortcut = nextShortcut;
      if (nextShortcut !== this.quickLaunchShortcut) {
        this.quickLaunchShortcut = nextShortcut;
        this.hooks.onShortcutChanged?.(nextShortcut);
      }
    }

    saveConfig(next, this.configPath);
    if (typeof this.runtime.reloadConfig === 'function') {
      this.runtime.reloadConfig(next);
    } else {
      Object.assign(this.runtime.config, next);
    }
    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return this.getSettings();
  }

  async testRouterConnection(req?: TestConnectionRequest): Promise<TestConnectionResult> {
    const tempCfg: AppConfig = structuredClone(this.runtime.config);
    if (req?.provider) tempCfg.routerLlm.provider = req.provider;
    if (req?.model !== undefined) tempCfg.routerLlm.model = req.model.trim() || undefined;
    if (req?.baseUrl !== undefined) tempCfg.routerLlm.baseUrl = req.baseUrl.trim() || undefined;
    if (req?.thinking) {
      tempCfg.routerLlm.thinking = req.thinking as AppConfig['routerLlm']['thinking'];
    }

    const secretKey = req?.secretKeyName?.trim() || 'ROUTER_LLM_API_KEY';
    const hasTempKey = Boolean(req?.apiKey?.trim());
    const prevVal = process.env[secretKey];

    try {
      if (hasTempKey) {
        process.env[secretKey] = req!.apiKey!.trim();
      }
      const client = createRouterLlmClient(tempCfg);
      return await probeRouterLlm(client);
    } catch (err) {
      return {
        ok: false,
        latencyMs: 0,
        label: tempCfg.routerLlm.model || tempCfg.routerLlm.provider,
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (hasTempKey) {
        if (prevVal === undefined) delete process.env[secretKey];
        else process.env[secretKey] = prevVal;
      }
    }
  }

  async testDecisionConnection(
    req?: TestDecisionConnectionRequest,
  ): Promise<TestConnectionResult> {
    const tempCfg: AppConfig = structuredClone(this.runtime.config);
    tempCfg.decisionPreRouter.enabled = true;
    if (req?.model !== undefined && req.model.trim()) {
      tempCfg.decisionPreRouter.model = req.model.trim();
    }
    if (req?.baseUrl !== undefined) {
      tempCfg.decisionPreRouter.baseUrl = req.baseUrl.trim() || undefined;
    }
    if (req?.routerBaseUrl !== undefined) {
      tempCfg.routerLlm.baseUrl = req.routerBaseUrl.trim() || undefined;
    }

    const secretKey = req?.secretKeyName?.trim() || 'DASHSCOPE_API_KEY';
    const hasTempKey = Boolean(req?.apiKey?.trim());
    const prevPrimary = process.env[secretKey];
    const prevRouterKey = process.env.ROUTER_LLM_API_KEY;

    try {
      if (hasTempKey) {
        const cleanKey = req!.apiKey!.trim();
        process.env[secretKey] = cleanKey;
        if (secretKey !== 'DASHSCOPE_API_KEY' && secretKey !== 'ROUTER_LLM_API_KEY') {
          process.env.ROUTER_LLM_API_KEY = cleanKey;
        }
      }
      const client = createDecisionClientFromConfig(tempCfg);
      if (!client) {
        return {
          ok: false,
          latencyMs: 0,
          label: `systemone:${tempCfg.decisionPreRouter.model}`,
          detail: '未找到可用的 SystemOne 端点或 API Key（请填写支持 /systemone 的 Base URL 与 Key）',
        };
      }
      return await probeDecisionClient(client, tempCfg.decisionPreRouter.model);
    } catch (err) {
      return {
        ok: false,
        latencyMs: 0,
        label: `systemone:${tempCfg.decisionPreRouter.model}`,
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (hasTempKey) {
        if (prevPrimary === undefined) delete process.env[secretKey];
        else process.env[secretKey] = prevPrimary;
        if (secretKey !== 'DASHSCOPE_API_KEY' && secretKey !== 'ROUTER_LLM_API_KEY') {
          if (prevRouterKey === undefined) delete process.env.ROUTER_LLM_API_KEY;
          else process.env.ROUTER_LLM_API_KEY = prevRouterKey;
        }
      }
    }
  }

  async runDoctor(options?: { probe?: boolean }): Promise<DoctorReport> {
    const cfg = this.runtime.config;
    const piAdapter = this.runtime.adapters?.get('pi') ?? this.runtime.adapter;
    const defaultAdapter = this.runtime.adapters?.getDefault() ?? this.runtime.adapter;
    const [piHealth, agentHealth, detectedAgents] = await Promise.all([
      piAdapter.healthCheck(),
      defaultAdapter.healthCheck(),
      detectInstalledAgents(cfg),
    ]);
    const workspaces = this.runtime.dispatcher.refreshWorkspaces(true);
    const resetLocks = this.runtime.sessionRepo.resetStaleLocks();
    const routerResolution = describeRouterLlmResolution(cfg);
    const llmProbe = options?.probe
      ? await probeRouterLlm(createRouterLlmClient(cfg))
      : undefined;
    const decisionProbe =
      options?.probe && cfg.decisionPreRouter.enabled
        ? await this.testDecisionConnection()
        : undefined;

    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return {
      configPath: this.configPath,
      envPath: this.envPath,
      dbPath: this.dbPath,
      piHealth,
      defaultAgent: cfg.agent?.default ?? 'pi',
      agentHealth,
      detectedAgents,
      routerModel: this.runtime.dispatcher.routerModelLabel,
      routerResolution,
      llmProbe,
      decisionProbe,
      workspaceCount: workspaces.length,
      workspacePaths: [...cfg.workspaces],
      resetLocks,
      quickLaunchShortcut: this.quickLaunchShortcut,
      detectedTerminal: detectPreferredTerminal(),
    };
  }

  dispose(): void {
    void this.terminalManager.disposeAll();
    this.piBridge.dispose();
    this.unsubscribeMetrics();
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.dbWatcher) {
      this.dbWatcher.close();
      this.dbWatcher = null;
    }
    for (const [id, entry] of this.pendingClarifications.entries()) {
      entry.resolve(null);
      this.pendingClarifications.delete(id);
    }
    this.runtime.close();
  }

  private requestUserClarification(
    prompt: string,
    decision: PendingClarification['decision'],
    workspaces: WorkspaceProfile[],
    sourceWindow: 'main' | 'quick',
  ): Promise<RoutingCandidate | null> {
    const id = `clarify-${crypto.randomUUID().slice(0, 8)}`;
    const item: PendingClarification = {
      id,
      prompt,
      decision,
      workspaces,
      createdAt: new Date().toISOString(),
      sourceWindow,
    };

    return new Promise<RoutingCandidate | null>((resolve) => {
      this.pendingClarifications.set(id, { item, resolve });
      this.emit({ type: 'clarification:required', payload: item });
      this.hooks.onNotify?.({
        kind: 'clarify',
        title: '需要确认路由目标',
        body: `「${prompt.slice(0, 50)}」置信度 ${Math.round(decision.confidence * 100)}%，点击选择目标会话`,
      });
    });
  }

  private ensureLiveJob(
    job: JobRecord,
    plan: PlannedDispatch,
    status: LiveJobState['status'],
    queueDepth?: number,
  ): LiveJobState {
    const existing = this.liveJobs.get(job.id);
    if (existing) {
      existing.status = status;
      if (queueDepth !== undefined) existing.queueDepth = queueDepth;
      return existing;
    }
    const live: LiveJobState = {
      jobId: job.id,
      sessionId: job.sessionId,
      workspaceId: job.workspaceId,
      prompt: job.prompt,
      status,
      queueDepth,
      routing: this.pendingPlanMeta.get(plan),
      tools: [],
      output: '',
      createdAt: job.createdAt,
    };
    this.liveJobs.set(job.id, live);
    return live;
  }

  private markSelfWrite(): void {
    this.suppressWatchUntil = Date.now() + 600;
  }

  private startExternalDbWatcher(): void {
    const dir = path.dirname(this.dbPath);
    const baseName = path.basename(this.dbPath);
    const configDir = path.dirname(this.configPath);
    const configBaseName = path.basename(this.configPath);
    const envBaseName = path.basename(this.envPath);
    if (!fs.existsSync(dir)) return;

    let pendingConfigRefresh = false;

    try {
      this.dbWatcher = fs.watch(dir, (_eventType, filename) => {
        if (!filename) return;
        const isDbEvent = filename === baseName || filename === `${baseName}-wal`;
        const isConfigEvent =
          configDir === dir && (filename === configBaseName || filename === envBaseName);
        if (!isDbEvent && !isConfigEvent) return;
        if (Date.now() < this.suppressWatchUntil) return;

        if (isConfigEvent) {
          pendingConfigRefresh = true;
        }
        if (this.syncTimer) clearTimeout(this.syncTimer);
        this.syncTimer = setTimeout(() => {
          const shouldRefreshConfig = pendingConfigRefresh;
          pendingConfigRefresh = false;
          try {
            if (shouldRefreshConfig) {
              this.markSelfWrite();
              if (typeof this.runtime.reloadConfig === 'function') {
                this.runtime.reloadConfig();
              }
              this.runtime.dispatcher.refreshWorkspaces(true);
            }
            this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
          } catch {
            // 忽略短暂锁冲突或配置解析错误
          }
        }, 350);
      });
    } catch {
      // 文件监听不可用时优雅降级
    }
  }

  private emit(event: DesktopEvent): void {
    this.hooks.onEvent(event);
  }
}
