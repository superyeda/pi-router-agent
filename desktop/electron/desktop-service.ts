import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getConfigPath,
  getDbPath,
  JobManager,
  type JobRecord,
  type PlannedDispatch,
  type RoutingCandidate,
  type RouterRuntime,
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
  ResolveClarificationRequest,
  SubmitPromptRequest,
  SubmitPromptResponse,
  ToolStep,
} from '../shared/ipc-types.js';
import { readAndParseJobLog } from './log-parser.js';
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
  private readonly quickLaunchShortcut: string;
  private readonly dbPath: string;
  private readonly configPath: string;
  private readonly unsubscribeMetrics: () => void;

  constructor(
    private readonly runtime: RouterRuntime,
    private readonly hooks: DesktopServiceHooks,
    options?: DesktopServiceOptions,
  ) {
    this.quickLaunchShortcut = options?.quickLaunchShortcut ?? 'CommandOrControl+Shift+R';
    this.dbPath = options?.dbPath ?? getDbPath();
    this.configPath = options?.configPath ?? getConfigPath();

    // 清理异常退出残留锁
    this.runtime.sessionRepo.resetStaleLocks();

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
    const jobs = this.runtime.jobRepo.listRecent(60);
    const auditLogs = this.runtime.auditRepo.listRecent(30);

    const liveJobsRecord: Record<string, LiveJobState> = {};
    for (const [id, state] of this.liveJobs.entries()) {
      liveJobsRecord[id] = state;
    }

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

    // 异步非阻塞路由规划与入队，立刻返回 accepted，避免阻塞输入框继续发送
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
    const { terminal } = await launchTerminalAttach({
      piConfig: this.runtime.config.pi,
      cwd: ws.path,
      externalSessionId: session.externalSessionId,
    });
    return { ok: true, terminal };
  }

  async runDoctor(): Promise<DoctorReport> {
    const piHealth = await this.runtime.adapter.healthCheck();
    const workspaces = this.runtime.dispatcher.refreshWorkspaces(true);
    const resetLocks = this.runtime.sessionRepo.resetStaleLocks();
    this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
    return {
      configPath: this.configPath,
      dbPath: this.dbPath,
      piHealth,
      routerModel: this.runtime.dispatcher.routerModelLabel,
      workspaceCount: workspaces.length,
      workspacePaths: [...this.runtime.config.workspaces],
      resetLocks,
      quickLaunchShortcut: this.quickLaunchShortcut,
      detectedTerminal: detectPreferredTerminal(),
    };
  }

  dispose(): void {
    this.unsubscribeMetrics();
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.dbWatcher) {
      this.dbWatcher.close();
      this.dbWatcher = null;
    }
    // 取消挂起的歧义确认避免悬空 Promise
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
    if (!fs.existsSync(dir)) return;

    let pendingConfigRefresh = false;

    try {
      this.dbWatcher = fs.watch(dir, (_eventType, filename) => {
        if (!filename) return;
        const isDbEvent = filename === baseName || filename === `${baseName}-wal`;
        const isConfigEvent = configDir === dir && filename === configBaseName;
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
              this.runtime.dispatcher.refreshWorkspaces(true);
            }
            this.emit({ type: 'snapshot:sync', payload: this.getSnapshot(true) });
          } catch {
            // 忽略短暂锁冲突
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
