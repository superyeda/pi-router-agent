import fs from 'node:fs';
import path from 'node:path';
import { getHomeDir } from '../config/config.js';
import type { JobRecord, JobRepo } from '../store/job-repo.js';
import type { DispatchOutcome, PlannedDispatch, RouterDispatcher } from './dispatcher.js';

export interface ActiveJobSummary {
  jobId: string;
  sessionId: string;
  workspaceId: string;
  title: string;
  status: 'queued' | 'running';
}

export interface JobManagerEvents {
  onQueued?: (job: JobRecord, plan: PlannedDispatch, queueDepth: number) => void;
  onStarted?: (job: JobRecord, plan: PlannedDispatch) => void;
  onToolStart?: (job: JobRecord, toolName: string, summary: string) => void;
  onToolEnd?: (job: JobRecord, toolName: string, isError: boolean, durationMs?: number) => void;
  onTextDelta?: (job: JobRecord, delta: string) => void;
  onCompleted?: (job: JobRecord, outcome: DispatchOutcome, durationMs: number) => void;
  onFailed?: (job: JobRecord, errorMessage: string, durationMs: number) => void;
  onStatsChanged?: (stats: JobManagerStats) => void;
}

export interface JobManagerStats {
  running: ActiveJobSummary[];
  queued: ActiveJobSummary[];
  completedCount: number;
  failedCount: number;
}

interface QueuedTask {
  job: JobRecord;
  plan: PlannedDispatch;
  resolveDone: () => void;
}

export function getLogsDir(): string {
  return path.join(getHomeDir(), 'logs');
}

/**
 * 并发任务调度器：
 * - 不同 Session 真正并行执行；
 * - 同一 Session 自动按 FIFO 队列串行衔接，彻底消除并发锁报错；
 * - 每个 Job 的完整输出持久化至独立日志文件，支持单窗口隔离与跨窗口 watch。
 */
export class JobManager {
  private readonly sessionQueues = new Map<string, QueuedTask[]>();
  private readonly runningSessions = new Set<string>();
  private readonly runningMap = new Map<string, ActiveJobSummary>();
  private readonly queuedMap = new Map<string, ActiveJobSummary>();
  private completedCount = 0;
  private failedCount = 0;

  constructor(
    private readonly dispatcher: RouterDispatcher,
    private readonly jobRepo: JobRepo,
    private readonly events: JobManagerEvents = {},
    private readonly logsDir = getLogsDir(),
  ) {}

  enqueue(plan: PlannedDispatch): { job: JobRecord; queuedBehindRunning: boolean; done: Promise<void> } {
    fs.mkdirSync(this.logsDir, { recursive: true });
    const tmpName = `${plan.session.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.log`;
    const logPath = path.join(this.logsDir, tmpName);

    const job = this.jobRepo.create({
      sessionId: plan.session.id,
      workspaceId: plan.workspace.id,
      prompt: plan.rawPrompt,
      logPath,
    });

    const summary: ActiveJobSummary = {
      jobId: job.id,
      sessionId: plan.session.id,
      workspaceId: plan.workspace.id,
      title: plan.session.title,
      status: 'queued',
    };

    const queue = this.sessionQueues.get(plan.session.id) ?? [];
    const queuedBehindRunning = this.runningSessions.has(plan.session.id) || queue.length > 0;

    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    queue.push({ job, plan, resolveDone });
    this.sessionQueues.set(plan.session.id, queue);
    this.queuedMap.set(job.id, summary);

    this.appendLog(
      logPath,
      `=== Job ${job.id} | #${plan.session.id} (${plan.workspace.id}) ===\nPrompt: ${plan.rawPrompt}\n\n`,
    );

    if (queuedBehindRunning) {
      this.events.onQueued?.(job, plan, queue.length);
    }
    this.emitStats();

    void this.pumpSession(plan.session.id);

    return { job, queuedBehindRunning, done };
  }

  getStats(): JobManagerStats {
    return {
      running: Array.from(this.runningMap.values()),
      queued: Array.from(this.queuedMap.values()),
      completedCount: this.completedCount,
      failedCount: this.failedCount,
    };
  }

  hasActiveWork(): boolean {
    return this.runningMap.size > 0 || this.queuedMap.size > 0;
  }

  async waitForAll(): Promise<void> {
    while (this.hasActiveWork()) {
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private async pumpSession(sessionId: string): Promise<void> {
    if (this.runningSessions.has(sessionId)) return;
    const queue = this.sessionQueues.get(sessionId);
    if (!queue || queue.length === 0) return;

    this.runningSessions.add(sessionId);

    try {
      while (queue.length > 0) {
        const task = queue.shift()!;
        const { job, plan, resolveDone } = task;

        this.queuedMap.delete(job.id);
        this.runningMap.set(job.id, {
          jobId: job.id,
          sessionId: plan.session.id,
          workspaceId: plan.workspace.id,
          title: plan.session.title,
          status: 'running',
        });

        this.jobRepo.markRunning(job.id);
        this.events.onStarted?.(job, plan);
        this.emitStats();

        const startedAt = Date.now();
        try {
          const outcome = await this.dispatcher.executePlanned(plan, {
            streamCallbacks: {
              onToolStart: (toolName, summary) => {
                this.appendLog(job.logPath, `\n▸ [${toolName}] ${summary}\n`);
                this.events.onToolStart?.(job, toolName, summary);
              },
              onToolEnd: (toolName, isError, durationMs) => {
                if (isError) {
                  this.appendLog(job.logPath, `✗ [${toolName}] failed\n`);
                }
                this.events.onToolEnd?.(job, toolName, isError, durationMs);
              },
              onTextDelta: (delta) => {
                this.appendLog(job.logPath, delta);
                this.events.onTextDelta?.(job, delta);
              },
            },
          });

          const durationMs = Date.now() - startedAt;
          const reply = outcome.runResult?.assistantReply ?? '';
          this.appendLog(job.logPath, `\n\n=== Completed (${durationMs}ms) ===\n`);
          this.jobRepo.markCompleted(job.id, reply.replace(/\s+/g, ' ').trim());
          this.completedCount += 1;
          this.runningMap.delete(job.id);
          this.emitStats();
          this.events.onCompleted?.(job, outcome, durationMs);
        } catch (err) {
          const durationMs = Date.now() - startedAt;
          const msg = err instanceof Error ? err.message : String(err);
          this.appendLog(job.logPath, `\n\n=== Failed (${durationMs}ms): ${msg} ===\n`);
          this.jobRepo.markFailed(job.id, msg);
          this.failedCount += 1;
          this.runningMap.delete(job.id);
          this.emitStats();
          this.events.onFailed?.(job, msg, durationMs);
        } finally {
          resolveDone();
        }
      }
    } finally {
      this.runningSessions.delete(sessionId);
      if ((this.sessionQueues.get(sessionId)?.length ?? 0) === 0) {
        this.sessionQueues.delete(sessionId);
      }
    }
  }

  private emitStats(): void {
    this.events.onStatsChanged?.(this.getStats());
  }

  private appendLog(logPath: string, text: string): void {
    try {
      fs.appendFileSync(logPath, text, 'utf-8');
    } catch {
      // 日志写入失败不应中断任务执行
    }
  }
}
