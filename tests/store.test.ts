import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, saveConfig } from '../src/config/config.js';
import { AuditRepo } from '../src/store/audit-repo.js';
import { openDatabase } from '../src/store/db.js';
import { JobRepo } from '../src/store/job-repo.js';
import { SessionRepo } from '../src/store/session-repo.js';
import { WorkspaceRepo } from '../src/store/workspace-repo.js';

describe('config & store layer', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads default config and saves/reloads valid config', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-cfg-'));
    tmpDirs.push(tmp);
    const cfgPath = path.join(tmp, 'config.json');

    const defaults = loadConfig(cfgPath);
    expect(defaults.workspaces).toEqual([]);
    expect(defaults.routerLlm.thinking).toBe('off');
    expect(defaults.agent.default).toBe('pi');
    expect(defaults.decisionPreRouter.enabled).toBe(false);
    expect(defaults.decisionPreRouter.model).toBe('decision-model-preview');
    expect(defaults.routing.autoExecuteThreshold).toBe(0.8);
    expect(defaults.routing.carryOverTurnLimit).toBe(12);
    expect(defaults.pi.binary).toBe('pi');

    const prevFlag = process.env.ROUTER_DECISION_PRE_ROUTER;
    try {
      process.env.ROUTER_DECISION_PRE_ROUTER = 'true';
      expect(loadConfig(cfgPath).decisionPreRouter.enabled).toBe(true);
    } finally {
      if (prevFlag === undefined) delete process.env.ROUTER_DECISION_PRE_ROUTER;
      else process.env.ROUTER_DECISION_PRE_ROUTER = prevFlag;
    }

    defaults.workspaces = ['/tmp/demo-a', '/tmp/demo-a', '/tmp/demo-b'];
    saveConfig(defaults, cfgPath);

    const reloaded = loadConfig(cfgPath);
    expect(reloaded.workspaces).toEqual(['/tmp/demo-a', '/tmp/demo-b']);
  });

  it('migrates legacy extraWorkspaces and ignores legacy workspaceRoots without error', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-legacy-cfg-'));
    tmpDirs.push(tmp);
    const cfgPath = path.join(tmp, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        workspaceRoots: ['/tmp/ignored-root'],
        ignoreDirs: ['dist'],
        extraWorkspaces: ['/tmp/manual-proj'],
      }),
      'utf-8',
    );

    const loaded = loadConfig(cfgPath);
    expect(loaded.workspaces).toEqual(['/tmp/manual-proj']);
  });

  it('throws explicit error on invalid JSON config', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-bad-cfg-'));
    tmpDirs.push(tmp);
    const cfgPath = path.join(tmp, 'config.json');
    fs.writeFileSync(cfgPath, '{invalid json', 'utf-8');

    expect(() => loadConfig(cfgPath)).toThrow(/JSON 解析失败/);
  });

  it('persists workspaces, sequential sessions, atomic locks, and audit logs', () => {
    const db = openDatabase(':memory:');
    const wsRepo = new WorkspaceRepo(db);
    const sessRepo = new SessionRepo(db);
    const auditRepo = new AuditRepo(db);

    const now = '2026-11-27T10:00:00.000Z';
    wsRepo.upsert({
      id: 'api-console',
      name: 'api-console',
      path: '/tmp/api-console',
      aliases: ['console', 'api'],
      description: 'API management console',
      techStack: ['TypeScript', 'Node.js'],
      gitBranch: 'main',
      recentCommits: ['fix auth token expiry'],
      recentPaths: ['src/auth'],
      lastModifiedAt: now,
      scannedAt: now,
    });

    expect(wsRepo.findByNameOrAlias('CONSOLE')?.id).toBe('api-console');

    const s1 = sessRepo.create({
      workspaceId: 'api-console',
      title: '修复登录过期',
      summary: '排查 JWT 刷新逻辑',
      touchedModules: ['src/auth/jwt.ts'],
      now,
    });
    const s2 = sessRepo.create({
      workspaceId: 'api-console',
      title: '优化列表分页',
      now: '2026-11-27T10:05:00.000Z',
    });

    expect(s1.id).toBe('s01');
    expect(s2.id).toBe('s02');
    expect(sessRepo.getLatest('api-console')?.id).toBe('s02');

    // 原子并发锁验证
    expect(sessRepo.acquireLock('s01')).toBe(true);
    expect(sessRepo.acquireLock('s01')).toBe(false);
    sessRepo.releaseLock('s01');
    expect(sessRepo.acquireLock('s01')).toBe(true);
    expect(sessRepo.resetStaleLocks()).toBe(1);

    // 状态卡更新与模块合并去重
    const updated = sessRepo.updateCard('s01', {
      summary: '已修复 refresh token 边界条件',
      touchedModules: ['src/auth/jwt.ts', 'tests/auth.test.ts'],
      incrementTurn: true,
    });
    expect(updated.turnCount).toBe(1);
    expect(updated.touchedModules).toEqual(['src/auth/jwt.ts', 'tests/auth.test.ts']);

    // 归档后不再出现在活跃列表中
    sessRepo.archive('s01');
    expect(sessRepo.listActive({ workspaceId: 'api-console' }).map((s) => s.id)).toEqual(['s02']);

    // 路由审计日志与纠偏记录
    const log = auditRepo.record({
      prompt: '把 token 刷新逻辑补单测',
      workspaceId: 'api-console',
      action: 'reuse',
      sessionId: 's02',
      confidence: 0.85,
      reason: '最近活跃',
      clarified: false,
      latencyMs: 420,
      source: 'decision',
    });
    expect(log.source).toBe('decision');
    auditRepo.markFixed(log.id, {
      workspaceId: 'api-console',
      action: 'new',
      sessionId: 's03',
    });
    const latestLog = auditRepo.getLatest();
    expect(latestLog?.fixed).toBe(true);
    expect(latestLog?.correctedAction).toBe('new');
    expect(latestLog?.source).toBe('decision');

    // JobRepo 按 sessionId 顺序查询
    const jobRepo = new JobRepo(db);
    const j1 = jobRepo.create({
      sessionId: 's02',
      workspaceId: 'api-console',
      prompt: '第一次任务',
      logPath: '/tmp/j1.log',
    });
    const j2 = jobRepo.create({
      sessionId: 's01',
      workspaceId: 'api-console',
      prompt: '其他会话任务',
      logPath: '/tmp/j2.log',
    });
    const j3 = jobRepo.create({
      sessionId: 's02',
      workspaceId: 'api-console',
      prompt: '第二次任务',
      logPath: '/tmp/j3.log',
    });
    expect(j2.id).toBe('j02');
    expect(jobRepo.listBySession('s02').map((j) => j.id)).toEqual([j1.id, j3.id]);
    expect(jobRepo.listRecent(30).map((j) => j.id)).toEqual([j3.id, j2.id, j1.id]);
    expect(jobRepo.listRecent(30, { includeArchived: false }).map((j) => j.id)).toEqual([
      j3.id,
      j1.id,
    ]);

    db.close();
  });
});
