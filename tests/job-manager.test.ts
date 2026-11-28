import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentRunRequest } from '../src/adapters/types.js';
import { RouterDispatcher } from '../src/app/dispatcher.js';
import { JobManager } from '../src/app/job-manager.js';
import { AppConfigSchema } from '../src/config/config.js';
import type { RouterLlmClient } from '../src/router/llm-client.js';
import { AuditRepo } from '../src/store/audit-repo.js';
import { openDatabase } from '../src/store/db.js';
import { JobRepo } from '../src/store/job-repo.js';
import { SessionRepo } from '../src/store/session-repo.js';
import { WorkspaceRepo } from '../src/store/workspace-repo.js';

describe('JobManager concurrency & per-session FIFO queue', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs different sessions concurrently and queues same-session jobs sequentially', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-jobs-'));
    tmpDirs.push(tmp);
    const wsA = path.join(tmp, 'proj-a');
    const wsB = path.join(tmp, 'proj-b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.writeFileSync(path.join(wsA, 'package.json'), '{"name":"proj-a"}');
    fs.writeFileSync(path.join(wsB, 'package.json'), '{"name":"proj-b"}');

    const db = openDatabase(':memory:');
    const wsRepo = new WorkspaceRepo(db);
    const sessRepo = new SessionRepo(db);
    const auditRepo = new AuditRepo(db);
    const jobRepo = new JobRepo(db);
    const config = AppConfigSchema.parse({ workspaces: [wsA, wsB] });

    const llm: RouterLlmClient = {
      label: 'mock',
      async completeJson() {
        return {
          title: '任务',
          summary: '完成',
          status: 'active',
          touchedModules: [],
        };
      },
    };

    const timeline: string[] = [];
    let activeParallel = 0;
    let maxParallel = 0;

    const adapter: AgentAdapter = {
      name: 'pi',
      async run(req: AgentRunRequest, cb) {
        activeParallel += 1;
        maxParallel = Math.max(maxParallel, activeParallel);
        timeline.push(`start:${req.prompt}`);
        cb?.onTextDelta?.(`reply:${req.prompt}`);
        await new Promise((r) => setTimeout(r, 60));
        timeline.push(`end:${req.prompt}`);
        activeParallel -= 1;
        return {
          externalSessionId: req.externalSessionId,
          assistantReply: `done:${req.prompt}`,
          observedFiles: [],
          aborted: false,
          stopReason: 'stop',
        };
      },
      async attach() {
        return 0;
      },
      async healthCheck() {
        return { ok: true, detail: 'ok' };
      },
    };

    const dispatcher = new RouterDispatcher(config, wsRepo, sessRepo, auditRepo, llm, adapter);
    dispatcher.refreshWorkspaces(true);

    const queuedEvents: string[] = [];
    const logsDir = path.join(tmp, 'logs');
    const manager = new JobManager(
      dispatcher,
      jobRepo,
      {
        onQueued(job) {
          queuedEvents.push(job.id);
        },
      },
      logsDir,
    );

    const planA1 = dispatcher.planForTarget('A-1', {
      workspaceId: 'proj-a',
      action: 'new',
      sessionId: null,
    });
    const planB1 = dispatcher.planForTarget('B-1', {
      workspaceId: 'proj-b',
      action: 'new',
      sessionId: null,
    });
    const planA2 = dispatcher.planForTarget('A-2', {
      workspaceId: 'proj-a',
      action: 'reuse',
      sessionId: planA1.session.id,
    });

    const jA1 = manager.enqueue(planA1);
    const jB1 = manager.enqueue(planB1);
    const jA2 = manager.enqueue(planA2);

    expect(jA1.queuedBehindRunning).toBe(false);
    expect(jB1.queuedBehindRunning).toBe(false);
    expect(jA2.queuedBehindRunning).toBe(true);
    expect(queuedEvents).toEqual([jA2.job.id]);

    await Promise.all([jA1.done, jB1.done, jA2.done]);

    // 不同 Session 确实并行跑了起来
    expect(maxParallel).toBe(2);
    // 同 Session 的 A-2 严格在 A-1 结束后才开始
    expect(timeline.indexOf('end:A-1')).toBeLessThan(timeline.indexOf('start:A-2'));
    // 日志落盘且状态为 completed
    const saved = jobRepo.getById(jA1.job.id)!;
    expect(saved.status).toBe('completed');
    expect(fs.readFileSync(saved.logPath, 'utf-8')).toContain('reply:A-1');

    db.close();
  });
});
