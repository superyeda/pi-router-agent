import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../src/adapters/registry.js';
import type { AgentAdapter, AgentRunRequest } from '../src/adapters/types.js';
import { buildCarryOverPrompt, RouterDispatcher } from '../src/app/dispatcher.js';
import { createRuntime } from '../src/app/runtime.js';
import { AppConfigSchema, loadConfig, saveConfig } from '../src/config/config.js';
import type { RouterLlmClient } from '../src/router/llm-client.js';
import { AuditRepo } from '../src/store/audit-repo.js';
import { openDatabase } from '../src/store/db.js';
import { SessionRepo } from '../src/store/session-repo.js';
import { WorkspaceRepo } from '../src/store/workspace-repo.js';

describe('RouterDispatcher end-to-end orchestration', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupFixture(llmResponses: unknown[]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-disp-'));
    tmpDirs.push(root);

    const projA = path.join(root, 'payment-api');
    fs.mkdirSync(projA, { recursive: true });
    fs.writeFileSync(
      path.join(projA, 'package.json'),
      JSON.stringify({ name: 'payment-api', description: 'Stripe payment backend' }),
    );

    const configPath = path.join(root, 'config.json');
    const db = openDatabase(':memory:');
    const wsRepo = new WorkspaceRepo(db);
    const sessRepo = new SessionRepo(db);
    const auditRepo = new AuditRepo(db);
    const config = AppConfigSchema.parse({
      workspaces: [projA],
      routing: { carryOverTurnLimit: 2 },
    });

    let callIdx = 0;
    const llmClient: RouterLlmClient = {
      label: 'mock',
      async completeJson() {
        const res = llmResponses[callIdx] ?? llmResponses[llmResponses.length - 1];
        callIdx += 1;
        return res;
      },
    };

    const recordedRuns: AgentRunRequest[] = [];
    const adapter: AgentAdapter = {
      name: 'pi',
      async run(req) {
        recordedRuns.push(req);
        return {
          externalSessionId: req.externalSessionId,
          assistantReply: `已完成: ${req.prompt.slice(0, 30)}`,
          observedFiles: ['src/stripe/webhook.ts'],
          aborted: false,
          stopReason: 'stop',
        };
      },
      async attach() {
        return 0;
      },
      async healthCheck() {
        return { ok: true, detail: 'mock pi' };
      },
    };

    const dispatcher = new RouterDispatcher(
      config,
      wsRepo,
      sessRepo,
      auditRepo,
      llmClient,
      adapter,
      undefined,
      configPath,
    );

    return { root, configPath, db, wsRepo, sessRepo, auditRepo, dispatcher, recordedRuns };
  }

  it('creates session, updates card, reuses it, then triggers carry_over at turn limit', async () => {
    const { db, sessRepo, dispatcher, recordedRuns } = setupFixture([
      // 1. 首次路由 -> new
      {
        workspaceId: 'payment-api',
        action: 'new',
        sessionId: null,
        matchStrength: 'exact',
        ambiguity: 'none',
        evidence: ['explicit_repo_name'],
        reason: '支付后端新建 webhook 任务',
        suggestedTitle: 'Webhook 验签修复',
        runnerUp: null,
      },
      // 1. 状态卡更新
      {
        title: 'Webhook 验签修复',
        summary: '已定位 Stripe webhook 签名校验失败原因',
        status: 'active',
        touchedModules: ['src/stripe/webhook.ts'],
      },
      // 2. 第二轮追问 -> reuse s01
      {
        workspaceId: 'payment-api',
        action: 'reuse',
        sessionId: 's01',
        matchStrength: 'strong',
        ambiguity: 'none',
        evidence: ['same_topic'],
        reason: '延续 webhook 验签修复',
        suggestedTitle: 'Webhook 验签修复',
        runnerUp: null,
      },
      // 2. 状态卡更新 (turnCount -> 2，达到 carryOverTurnLimit=2)
      {
        title: 'Webhook 验签修复',
        summary: '已修复验签并补齐边界单测',
        status: 'active',
        touchedModules: ['src/stripe/webhook.ts'],
      },
      // 3. 第三轮追问 -> 命中 s01 但轮次已达上限，自动升级 carry_over 创建 s02
      {
        workspaceId: 'payment-api',
        action: 'reuse',
        sessionId: 's01',
        matchStrength: 'strong',
        ambiguity: 'none',
        evidence: ['same_topic'],
        reason: '继续 webhook 重试逻辑',
        suggestedTitle: 'Webhook 重试（续）',
        runnerUp: null,
      },
      // 3. 状态卡更新
      {
        title: 'Webhook 重试（续）',
        summary: '已增加幂等重试机制',
        status: 'active',
        touchedModules: ['src/stripe/webhook.ts'],
      },
    ]);

    const r1 = await dispatcher.dispatch('给 payment-api 修一下 webhook 验签');
    expect(r1.session?.id).toBe('s01');
    expect(r1.session?.turnCount).toBe(1);
    expect(r1.session?.touchedModules).toContain('src/stripe/webhook.ts');

    const r2 = await dispatcher.dispatch('把刚才那个验签补上单测');
    expect(r2.decision.action).toBe('reuse');
    expect(r2.session?.id).toBe('s01');
    expect(r2.session?.turnCount).toBe(2);
    expect(recordedRuns[1]!.externalSessionId).toBe(recordedRuns[0]!.externalSessionId);

    const r3 = await dispatcher.dispatch('顺便再加一下 webhook 幂等重试');
    expect(r3.decision.action).toBe('carry_over');
    expect(r3.session?.id).toBe('s02');
    expect(recordedRuns[2]!.externalSessionId).not.toBe(recordedRuns[0]!.externalSessionId);
    expect(recordedRuns[2]!.prompt).toContain('前情摘要');
    expect(sessRepo.getById('s01')?.status).toBe('archived');

    db.close();
  });

  it('adds and removes workspaces with config persistence and db cleanup', () => {
    const { root, configPath, db, wsRepo, dispatcher } = setupFixture([]);
    const extraDir = path.join(root, 'extra-ui');
    fs.mkdirSync(extraDir, { recursive: true });
    fs.writeFileSync(path.join(extraDir, 'package.json'), JSON.stringify({ name: 'extra-ui' }));

    const added = dispatcher.addWorkspaces([extraDir, extraDir]);
    expect(added.added.map((w) => w.id)).toEqual(['extra-ui']);
    expect(added.skipped).toEqual([path.resolve(extraDir)]);
    expect(loadConfig(configPath).workspaces).toContain(path.resolve(extraDir));
    expect(wsRepo.getById('extra-ui')).not.toBeNull();

    expect(() => dispatcher.addWorkspaces([path.join(root, 'non-existent')])).toThrow(/不存在/);

    const removed = dispatcher.removeWorkspace('extra-ui');
    expect(removed.removed?.id).toBe('extra-ui');
    expect(wsRepo.getById('extra-ui')).toBeNull();
    expect(loadConfig(configPath).workspaces).not.toContain(path.resolve(extraDir));

    db.close();
  });

  it('keeps leading slash skill/command at the start of carry_over prompt', () => {
    const carried = buildCarryOverPrompt(
      {
        id: 's01',
        seq: 1,
        externalSessionId: 'ext-1',
        adapter: 'pi',
        workspaceId: 'payment-api',
        title: '支付模块重构',
        summary: '已梳理 Stripe 回调逻辑',
        touchedModules: ['src/stripe.ts'],
        status: 'active',
        runState: 'idle',
        turnCount: 12,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActiveAt: '2026-01-01T00:00:00.000Z',
      },
      '/skill:grill-me 继续校验幂等键设计',
    );
    expect(carried.startsWith('/skill:grill-me 继续校验幂等键设计\n\n[前情摘要')).toBe(true);
  });

  it('treats reused session with turnCount=0 as new session until first turn succeeds', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-disp-retry-'));
    tmpDirs.push(root);
    const projA = path.join(root, 'payment-api');
    fs.mkdirSync(projA, { recursive: true });
    fs.writeFileSync(path.join(projA, 'package.json'), JSON.stringify({ name: 'payment-api' }));

    const configPath = path.join(root, 'config.json');
    const db = openDatabase(':memory:');
    const wsRepo = new WorkspaceRepo(db);
    const sessRepo = new SessionRepo(db);
    const auditRepo = new AuditRepo(db);
    const config = AppConfigSchema.parse({
      workspaces: [projA],
      agent: { default: 'antigravity' },
    });

    let callIdx = 0;
    const llmClient: RouterLlmClient = {
      label: 'mock',
      async completeJson() {
        callIdx += 1;
        return {
          title: 'Antigravity 测试会话',
          summary: `第 ${callIdx} 次`,
          status: 'active',
          touchedModules: [],
        };
      },
    };

    const recordedRuns: AgentRunRequest[] = [];
    let shouldFail = true;
    const registry = new AdapterRegistry(config);
    const mockAntigravityAdapter: AgentAdapter = {
      name: 'antigravity',
      async run(req) {
        recordedRuns.push(req);
        if (shouldFail) {
          throw new Error('需要登录认证');
        }
        return {
          externalSessionId: 'agy-real-session-1',
          assistantReply: 'OK',
          observedFiles: [],
          aborted: false,
          stopReason: 'stop',
        };
      },
      async attach() {
        return 0;
      },
      async healthCheck() {
        return { ok: true, detail: 'mock agy' };
      },
    };
    const origGet = registry.get.bind(registry);
    registry.get = (name) => (name === 'antigravity' ? mockAntigravityAdapter : origGet(name));
    registry.getForWorkspace = () => mockAntigravityAdapter;

    const dispatcher = new RouterDispatcher(
      config,
      wsRepo,
      sessRepo,
      auditRepo,
      llmClient,
      registry,
      undefined,
      configPath,
    );

    // 第 1 次：新建会话失败，turnCount 保持 0
    await expect(dispatcher.dispatch('@payment-api /new 你好')).rejects.toThrow(/登录认证/);
    const created = sessRepo.getLatest('payment-api')!;
    expect(created.adapter).toBe('antigravity');
    expect(created.turnCount).toBe(0);
    expect(recordedRuns[0]?.isNewSession).toBe(true);

    // 第 2 次：reuse 尚未成功的 s01，仍应作为新会话启动而不带 --resume
    shouldFail = false;
    const res2 = await dispatcher.dispatch(`@payment-api #${created.id} 再试一次`);
    expect(recordedRuns[1]?.isNewSession).toBe(true);
    expect(res2.session?.turnCount).toBe(1);
    expect(res2.session?.externalSessionId).toBe('agy-real-session-1');

    // 第 3 次：已有成功轮次 (turnCount=1)，reuse 应携带 isNewSession=false 恢复会话
    await dispatcher.dispatch(`@payment-api #${created.id} 继续第三轮`);
    expect(recordedRuns[2]?.isNewSession).toBe(false);
    expect(recordedRuns[2]?.externalSessionId).toBe('agy-real-session-1');

    db.close();
  });

  it('syncs runtime.config, runtime.adapter, and dispatcher adapters on reloadConfig', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-runtime-reload-'));
    tmpDirs.push(root);
    const projA = path.join(root, 'demo-app');
    fs.mkdirSync(projA, { recursive: true });
    fs.writeFileSync(path.join(projA, 'package.json'), JSON.stringify({ name: 'demo-app' }));

    const configPath = path.join(root, 'config.json');
    const initialCfg = AppConfigSchema.parse({
      workspaces: [projA],
      routerLlm: { provider: 'ollama', model: 'qwen2.5:7b' },
      agent: { default: 'pi' },
    });
    saveConfig(initialCfg, configPath);

    const runtime = createRuntime({ configPath, dbPath: ':memory:' });
    try {
      expect(runtime.config.agent.default).toBe('pi');
      expect(runtime.adapter.name).toBe('pi');

      const nextCfg = loadConfig(configPath);
      nextCfg.agent.default = 'antigravity';
      saveConfig(nextCfg, configPath);
      runtime.reloadConfig(nextCfg);

      expect(runtime.config.agent.default).toBe('antigravity');
      expect(runtime.adapter.name).toBe('antigravity');
      expect(runtime.adapters.getDefault().name).toBe('antigravity');

      const planned = await runtime.dispatcher.plan('@demo-app /new 检查一下', { dryRun: true });
      expect(planned.status).toBe('planned');
      if (planned.status === 'planned') {
        expect(planned.plan.session.adapter).toBe('antigravity');
      }
    } finally {
      runtime.close();
    }
  });
});
