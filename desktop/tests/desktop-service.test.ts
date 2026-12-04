import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type AgentAdapter,
  type AgentRunRequest,
  type AgentRunResult,
  type AgentStreamCallbacks,
  AuditRepo,
  JobRepo,
  loadConfig,
  openDatabase,
  RouterDispatcher,
  RouterMetricsRepo,
  type RouterRuntime,
  SessionRepo,
  WorkspaceRepo,
} from 'pi-router-agent/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouterDesktopService } from '../electron/desktop-service.js';
import { formatCompactionError } from '../electron/pi-session-bridge.js';
import type { DesktopEvent } from '../shared/ipc-types.js';

function createMockRuntime(tmpDir: string, llmOutput: Record<string, unknown>) {
  const configPath = path.join(tmpDir, 'config.json');
  const config = loadConfig(configPath);
  const wsPath = path.join(tmpDir, 'demo-app');
  fs.mkdirSync(wsPath, { recursive: true });
  config.workspaces = [wsPath];
  const db = openDatabase(':memory:');
  const workspaceRepo = new WorkspaceRepo(db);
  const sessionRepo = new SessionRepo(db);
  const auditRepo = new AuditRepo(db);
  const jobRepo = new JobRepo(db);
  const routerMetricsRepo = new RouterMetricsRepo(db);

  const now = new Date().toISOString();
  workspaceRepo.upsert({
    id: 'demo-app',
    name: 'demo-app',
    path: wsPath,
    aliases: ['demo'],
    description: 'Demo application workspace',
    techStack: ['TypeScript'],
    gitBranch: 'main',
    recentCommits: ['feat: init'],
    recentPaths: ['src/index.ts'],
    lastModifiedAt: now,
    scannedAt: now,
  });

  const llmClient = {
    label: 'mock-llm',
    async completeJson(_sys: string, user: string, reportUsage?: (usage: {
      inputTokens: number; outputTokens: number; totalTokens: number;
    }) => void) {
      reportUsage?.({ inputTokens: 20, outputTokens: 5, totalTokens: 25 });
      if (user.includes('会话状态卡')) {
        return {
          title: '已完成测试任务',
          summary: '执行了工具并输出回复',
          status: 'active',
          touchedModules: ['src/index.ts'],
        };
      }
      return llmOutput;
    },
  };

  const adapter: AgentAdapter = {
    name: 'pi',
    async run(req: AgentRunRequest, callbacks?: AgentStreamCallbacks): Promise<AgentRunResult> {
      callbacks?.onToolStart?.('read', 'src/index.ts');
      callbacks?.onToolEnd?.('read', false, 15);
      callbacks?.onTextDelta?.('你好，');
      callbacks?.onTextDelta?.(`已处理：${req.prompt}`);
      return {
        externalSessionId: req.externalSessionId,
        assistantReply: `你好，已处理：${req.prompt}`,
        observedFiles: ['src/index.ts'],
        aborted: false,
        stopReason: 'stop',
      };
    },
    async attach() {
      return 0;
    },
    async healthCheck() {
      return { ok: true, detail: 'pi 0.0.0-mock' };
    },
  };

  const dispatcher = new RouterDispatcher(
    config,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    llmClient,
    adapter,
    routerMetricsRepo,
    configPath,
  );

  // 避免测试时覆盖我们手工插入的 workspace 缓存
  dispatcher.refreshWorkspaces = () => workspaceRepo.listAll();

  const runtime = {
    config,
    configPath,
    db,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    jobRepo,
    routerMetricsRepo,
    llmClient,
    adapter,
    dispatcher,
    close: () => db.close(),
  } as unknown as RouterRuntime;

  return runtime;
}

describe('RouterDesktopService', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('streams tool & text events on explicit dispatch and parses persisted logs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-desktop-svc-'));
    tmpDirs.push(tmp);
    const runtime = createMockRuntime(tmp, {});
    const events: DesktopEvent[] = [];
    const notifications: unknown[] = [];

    const service = new RouterDesktopService(
      runtime,
      { onEvent: (e) => events.push(e), onNotify: (notice) => notifications.push(notice) },
      {
        dbPath: ':memory:',
        logsDir: path.join(tmp, 'logs'),
        enableExternalDbWatch: false,
      },
    );

    const res = await service.submitPrompt({ prompt: '@demo-app /new 帮我加个健康检查接口', sourceWindow: 'quick' });
    expect(res.accepted).toBe(true);

    // 等待异步任务完成
    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === 'job:completed')) resolve();
        else setTimeout(check, 20);
      };
      check();
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: 'routing:receipt', payload: expect.objectContaining({ sourceWindow: 'quick' }),
    }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'routing:metrics' }));
    expect(events.some((e) => e.type === 'job:tool_start')).toBe(true);
    expect(events.some((e) => e.type === 'job:tool_end')).toBe(true);
    expect(events.some((e) => e.type === 'job:text_delta')).toBe(true);

    const snap = service.getSnapshot(true);
    expect(snap.sessions.length).toBe(1);
    const sid = snap.sessions[0]!.id;
    expect(snap.routerMetrics).toMatchObject([{ kind: 'session_card', calls: 1, totalTokens: 25 }]);
    expect(notifications).toMatchObject([{ kind: 'completed', sessionId: sid }]);
    const sessionData = service.getSessionJobs(sid);
    expect(sessionData.jobs.length).toBe(1);
    const parsed = sessionData.logs[sessionData.jobs[0]!.id];
    expect(parsed?.tools[0]?.toolName).toBe('read');
    expect(parsed?.reply).toContain('帮我加个健康检查接口');

    service.dispose();
  });

  it('suspends low-confidence routing for async clarification and resumes upon user pick', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-desktop-clarify-'));
    tmpDirs.push(tmp);
    const runtime = createMockRuntime(tmp, {
      workspaceId: 'demo-app',
      action: 'clarify',
      sessionId: null,
      matchStrength: 'weak',
      ambiguity: 'high',
      evidence: [],
      reason: '目标项目描述模糊',
      suggestedTitle: '排查问题',
      runnerUp: null,
    });
    const events: DesktopEvent[] = [];

    const service = new RouterDesktopService(
      runtime,
      { onEvent: (e) => events.push(e) },
      {
        dbPath: ':memory:',
        logsDir: path.join(tmp, 'logs'),
        enableExternalDbWatch: false,
      },
    );

    await service.submitPrompt({ prompt: '帮我看一下那个报错', sourceWindow: 'quick' });

    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === 'clarification:required')) resolve();
        else setTimeout(check, 20);
      };
      check();
    });

    const clarifyEvt = events.find((e) => e.type === 'clarification:required');
    expect(clarifyEvt?.type).toBe('clarification:required');
    if (clarifyEvt?.type !== 'clarification:required') throw new Error('expected clarify');
    expect(service.getPendingClarificationCount()).toBe(1);
    expect(service.getSnapshot().routerMetrics).toMatchObject([{ kind: 'routing', calls: 1, totalTokens: 25 }]);

    const picked = clarifyEvt.payload.decision.candidates[0]!;
    const resolved = service.resolveClarification({
      clarifyId: clarifyEvt.payload.id,
      candidate: picked,
    });
    expect(resolved.ok).toBe(true);
    expect(service.getPendingClarificationCount()).toBe(0);

    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === 'job:completed')) resolve();
        else setTimeout(check, 20);
      };
      check();
    });

    const snap = service.getSnapshot(true);
    expect(snap.jobs[0]?.status).toBe('completed');

    // 验证一键纠偏重派 (/fix)
    const fixed = service.fixTarget({
      prompt: '帮我看一下那个报错',
      target: { workspaceId: 'demo-app', action: 'new', sessionId: null },
    });
    expect(fixed.job.id).toBe('j02');

    await service.waitForAll();
    service.dispose();
  });

  it('adds and removes user-selected workspaces and reports workspacePaths in doctor', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-desktop-ws-'));
    tmpDirs.push(tmp);
    const runtime = createMockRuntime(tmp, {});
    const events: DesktopEvent[] = [];

    const service = new RouterDesktopService(
      runtime,
      { onEvent: (e) => events.push(e) },
      {
        dbPath: ':memory:',
        configPath: runtime.configPath,
        logsDir: path.join(tmp, 'logs'),
        enableExternalDbWatch: false,
      },
    );

    const extraDir = path.join(tmp, 'worker-api');
    fs.mkdirSync(extraDir, { recursive: true });
    fs.writeFileSync(path.join(extraDir, 'package.json'), '{"name":"worker-api"}');

    const added = service.addWorkspaces([extraDir]);
    expect(added.added.map((w) => w.id)).toContain('worker-api');
    expect(events.some((e) => e.type === 'snapshot:sync')).toBe(true);

    const doctor = await service.runDoctor();
    expect(doctor.workspacePaths).toContain(path.resolve(extraDir));
    expect(doctor.defaultAgent).toBe('pi');
    expect(doctor.detectedAgents.length).toBeGreaterThanOrEqual(5);

    const removed = service.removeWorkspace('worker-api');
    expect(removed.ok).toBe(true);
    expect(removed.removedId).toBe('worker-api');
    expect(removed.workspaces.map((w) => w.id)).not.toContain('worker-api');

    service.dispose();
  });

  it('reads/saves settings with hot reload and scans parent directory for repos', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-desktop-settings-'));
    tmpDirs.push(tmp);
    const runtime = createMockRuntime(tmp, {});
    const events: DesktopEvent[] = [];

    const service = new RouterDesktopService(
      runtime,
      { onEvent: (e) => events.push(e) },
      {
        dbPath: ':memory:',
        configPath: runtime.configPath,
        logsDir: path.join(tmp, 'logs'),
        enableExternalDbWatch: false,
      },
    );

    const settings = await service.getSettings();
    expect(settings.defaultAgent).toBe('pi');
    expect(settings.agents.pi.approveProjectResources).toBe(true);
    expect(settings.routerLlm.provider).toBe('auto');

    const saved = await service.saveSettings({
      defaultAgent: 'claude-code',
      agents: { pi: { approveProjectResources: false } },
      routerLlm: { provider: 'ollama', model: 'qwen2.5:7b' },
      secrets: { OPENAI_API_KEY: 'sk-desktop-secret-9999' },
    });
    expect(saved.defaultAgent).toBe('claude-code');
    expect(saved.agents.pi.approveProjectResources).toBe(false);
    expect(saved.routerLlm.provider).toBe('ollama');
    expect(saved.secrets.OPENAI_API_KEY?.configured).toBe(true);
    expect(saved.secrets.OPENAI_API_KEY?.masked).toBe('sk-d...9999');

    const commands = await service.getPiCommands('demo-app');
    expect(commands.some((c) => c.command === '/compact' && c.source === 'builtin')).toBe(true);

    const scanParent = path.join(tmp, 'projects');
    fs.mkdirSync(path.join(scanParent, 'repo-one', '.git'), { recursive: true });
    const candidates = service.scanWorkspaceDir(scanParent);
    expect(candidates.map((c) => c.name)).toEqual(['repo-one']);

    // 未配置 SystemOne 端点/Key 时给出明确提示
    const missingRes = await service.testDecisionConnection({
      model: 'decision-model',
      baseUrl: '',
      routerBaseUrl: '',
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.detail).toContain('SystemOne');

    // 传入临时端点与 Key 进行探活（不污染外部环境变量）
    const fetchSpy = vi.fn(async () =>
      Response.json({
        model: 'decision-model',
        latency_ms: 55,
        answers: { is_ambiguous: { type: 'noul', noul: 0.02 } },
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const okRes = await service.testDecisionConnection({
        model: 'decision-model',
        baseUrl: 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-temp-decision-test',
        secretKeyName: 'DASHSCOPE_API_KEY',
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.detail).toContain('服务端 55ms');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    service.dispose();
  });

  it('lists workspace files for @ autocomplete (skipping .git/node_modules) and handles compaction errors gracefully', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-desktop-files-'));
    tmpDirs.push(tmp);
    const runtime = createMockRuntime(tmp, {});
    const wsPath = runtime.workspaceRepo.listAll()[0]!.path;

    fs.mkdirSync(path.join(wsPath, 'src', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(wsPath, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(wsPath, '.git', 'objects'), { recursive: true });
    fs.writeFileSync(path.join(wsPath, 'README.md'), '# Demo');
    fs.writeFileSync(path.join(wsPath, 'src', 'auth', 'jwt-helper.ts'), 'export {};');
    fs.writeFileSync(path.join(wsPath, 'node_modules', 'pkg', 'index.js'), '');
    fs.writeFileSync(path.join(wsPath, '.git', 'HEAD'), 'ref: refs/heads/main');

    const sess = runtime.sessionRepo.create({
      workspaceId: 'demo-app',
      title: '测试文件引用与压缩',
      adapter: 'pi',
    });

    const service = new RouterDesktopService(
      runtime,
      { onEvent: () => {} },
      {
        dbPath: ':memory:',
        logsDir: path.join(tmp, 'logs'),
        enableExternalDbWatch: false,
      },
    );

    const topFiles = service.piListFiles({ sessionId: sess.id, query: '' });
    expect(topFiles.map((f) => f.path)).toEqual(['src', 'README.md']);

    const fuzzyFiles = service.piListFiles({ sessionId: sess.id, query: 'jwt' });
    expect(fuzzyFiles.map((f) => f.path)).toEqual(['src/auth/jwt-helper.ts']);
    expect(
      service.piListFiles({ sessionId: sess.id, query: 'pkg' }).some((f) => f.path.includes('node_modules')),
    ).toBe(false);

    // 验证绝对路径与 ~/ 任意路径浏览
    const absBrowseDir = path.join(tmp, 'external-docs');
    fs.mkdirSync(absBrowseDir, { recursive: true });
    fs.writeFileSync(path.join(absBrowseDir, 'notes.md'), 'hi');
    const absHits = service.piListFiles({ sessionId: sess.id, query: `${absBrowseDir}/` });
    expect(absHits.map((f) => f.path)).toEqual([`${absBrowseDir.replace(/\\/g, '/')}/notes.md`]);

    const homeHits = service.piListFiles({ sessionId: sess.id, query: '~/' });
    expect(Array.isArray(homeHits)).toBe(true);
    for (const item of homeHits) {
      expect(item.path.startsWith('~/')).toBe(true);
    }

    // 验证系统文件选择器路径格式化（工作区内转相对路径，外部保留 ~ 或绝对路径）
    const formatted = service.formatPickedPiFiles(sess.id, [
      path.join(wsPath, 'src', 'auth', 'jwt-helper.ts'),
      path.join(absBrowseDir, 'notes.md'),
    ]);
    expect(formatted).toEqual([
      { path: 'src/auth/jwt-helper.ts', isDirectory: false },
      { path: `${absBrowseDir.replace(/\\/g, '/')}/notes.md`, isDirectory: false },
    ]);

    // 验证 compact 错误人性化格式化与 piCompact 不抛异常
    expect(formatCompactionError(new Error('Compaction failed: Nothing to compact (session too small)'))).toEqual({
      skipped: true,
      message: '当前会话内容较少，暂无需压缩上下文',
    });
    expect(formatCompactionError(new Error('Already compacted'))).toEqual({
      skipped: true,
      message: '当前会话刚刚已压缩，暂无需重复压缩',
    });

    // 注入 mock 已连接客户端验证 piCompact 返回结构化对象而非 throw
    const bridge = (service as unknown as { piBridge: { entries: Map<string, unknown> } }).piBridge;
    bridge.entries.set(sess.id, {
      sessionId: sess.id,
      externalSessionId: sess.externalSessionId,
      workspaceId: sess.workspaceId,
      cwd: wsPath,
      client: {
        isAlive: true,
        compact: async () => {
          throw new Error('Compaction failed: Nothing to compact (session too small)');
        },
        setUiHandlerActive: () => {},
      },
      unsubscribe: () => {},
      statusEntries: {},
      widgets: {},
      queuedSteering: [],
      queuedFollowUp: [],
      pinned: false,
    });

    const compactRes = await service.piCompact({ sessionId: sess.id });
    expect(compactRes).toEqual({
      ok: false,
      skipped: true,
      message: '当前会话内容较少，暂无需压缩上下文',
    });

    service.dispose();
  });

  it('excludes archived session jobs from snapshot while keeping session history accessible', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-desktop-archive-'));
    tmpDirs.push(tmp);
    const runtime = createMockRuntime(tmp, {});
    const events: DesktopEvent[] = [];

    const service = new RouterDesktopService(
      runtime,
      { onEvent: (e) => events.push(e) },
      {
        dbPath: ':memory:',
        logsDir: path.join(tmp, 'logs'),
        enableExternalDbWatch: false,
      },
    );

    await service.submitPrompt({ prompt: '@demo-app /new 即将被归档的需求' });
    await service.waitForAll();

    const beforeSnap = service.getSnapshot(true);
    expect(beforeSnap.sessions).toHaveLength(1);
    expect(beforeSnap.jobs).toHaveLength(1);
    const archivedSessionId = beforeSnap.sessions[0]!.id;

    await service.submitPrompt({ prompt: '@demo-app /new 保留的活跃需求' });
    await service.waitForAll();

    expect(service.getSnapshot(true).jobs).toHaveLength(2);

    const archiveRes = service.archiveSession(archivedSessionId);
    expect(archiveRes.ok).toBe(true);

    const afterSnap = service.getSnapshot(true);
    expect(afterSnap.jobs).toHaveLength(1);
    expect(afterSnap.jobs[0]?.sessionId).not.toBe(archivedSessionId);
    expect(afterSnap.jobs[0]?.prompt).toContain('保留的活跃需求');

    const archivedSessionJobs = service.getSessionJobs(archivedSessionId);
    expect(archivedSessionJobs.jobs).toHaveLength(1);
    expect(archivedSessionJobs.jobs[0]?.prompt).toContain('即将被归档的需求');

    service.dispose();
  });
});
