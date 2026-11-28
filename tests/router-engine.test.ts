import { describe, expect, it } from 'vitest';
import { AppConfigSchema } from '../src/config/config.js';
import { computeConfidence } from '../src/router/confidence.js';
import type { RouterLlmClient } from '../src/router/llm-client.js';
import { RouterEngine } from '../src/router/router-engine.js';
import type { SessionCard } from '../src/store/session-repo.js';
import type { WorkspaceProfile } from '../src/store/workspace-repo.js';

const NOW = new Date('2026-11-27T10:00:00.000Z');

const workspaces: WorkspaceProfile[] = [
  {
    id: 'api-fingerprint-console',
    name: 'api-fingerprint-console',
    path: '/tmp/api-fingerprint-console',
    aliases: ['fingerprint'],
    description: 'API fingerprint management console',
    techStack: ['TypeScript', 'React'],
    gitBranch: 'feat/auth',
    recentCommits: ['fix login token refresh'],
    recentPaths: ['src/auth'],
    lastModifiedAt: NOW.toISOString(),
    scannedAt: NOW.toISOString(),
  },
  {
    id: 'deskdrop',
    name: 'deskdrop',
    path: '/tmp/deskdrop',
    aliases: [],
    description: 'Local network file sharing app',
    techStack: ['Node.js', 'WebRTC'],
    gitBranch: 'main',
    recentCommits: ['add login pin code'],
    recentPaths: ['src/login'],
    lastModifiedAt: NOW.toISOString(),
    scannedAt: NOW.toISOString(),
  },
];

const sessions: SessionCard[] = [
  {
    id: 's01',
    seq: 1,
    externalSessionId: 'ext-1',
    adapter: 'pi',
    workspaceId: 'api-fingerprint-console',
    title: '登录 Token 刷新排查',
    summary: '正在修复 access token 过期后未自动刷新的问题',
    touchedModules: ['src/auth/token.ts'],
    status: 'active',
    runState: 'idle',
    turnCount: 3,
    createdAt: '2026-11-27T09:00:00.000Z',
    lastActiveAt: '2026-11-27T09:55:00.000Z',
  },
  {
    id: 's02',
    seq: 2,
    externalSessionId: 'ext-2',
    adapter: 'pi',
    workspaceId: 'deskdrop',
    title: '长对话重构',
    summary: '已迭代十几轮的传输层重构',
    touchedModules: ['src/transfer.ts'],
    status: 'active',
    runState: 'idle',
    turnCount: 12,
    createdAt: '2026-11-20T09:00:00.000Z',
    lastActiveAt: '2026-11-27T09:30:00.000Z',
  },
];

function mockLlm(response: unknown): RouterLlmClient {
  return {
    label: 'mock',
    async completeJson() {
      return response;
    },
  };
}

describe('computeConfidence (Rubric + Margin calibration)', () => {
  it('gives high confidence for strong match without ambiguity', () => {
    const res = computeConfidence({
      llmOutput: {
        workspaceId: 'api-fingerprint-console',
        action: 'reuse',
        sessionId: 's01',
        matchStrength: 'strong',
        ambiguity: 'none',
        evidence: ['same_topic'],
        reason: '延续鉴权排查',
        suggestedTitle: '登录排查',
        runnerUp: null,
      },
      targetSession: sessions[0]!,
      hasDeicticReference: true,
      uniqueMentionedWorkspaceId: null,
      staleSessionDays: 7,
      now: NOW,
    });
    expect(res.score).toBe(0.95);
  });

  it('penalizes tied runnerUp heavily to force clarification', () => {
    const res = computeConfidence({
      llmOutput: {
        workspaceId: 'api-fingerprint-console',
        action: 'new',
        sessionId: null,
        matchStrength: 'strong',
        ambiguity: 'minor',
        evidence: ['generic_login'],
        reason: '两个项目都有登录模块',
        suggestedTitle: '登录修复',
        runnerUp: {
          workspaceId: 'deskdrop',
          sessionId: null,
          matchStrength: 'strong',
          reason: 'deskdrop 近期也有 login 修改',
        },
      },
      targetSession: null,
      hasDeicticReference: false,
      uniqueMentionedWorkspaceId: null,
      staleSessionDays: 7,
      now: NOW,
    });
    // 0.85 - 0.10 (minor) - 0.25 (margin_tie) = 0.50 < 0.80
    expect(res.score).toBe(0.5);
  });

  it('applies recency & status decay on stale/done sessions', () => {
    const staleSession: SessionCard = {
      ...sessions[0]!,
      status: 'done',
      lastActiveAt: '2026-11-10T09:00:00.000Z',
    };
    const res = computeConfidence({
      llmOutput: {
        workspaceId: 'api-fingerprint-console',
        action: 'reuse',
        sessionId: 's01',
        matchStrength: 'strong',
        ambiguity: 'none',
        evidence: ['same_module'],
        reason: '同模块',
        suggestedTitle: '登录排查',
        runnerUp: null,
      },
      targetSession: staleSession,
      hasDeicticReference: false,
      uniqueMentionedWorkspaceId: null,
      staleSessionDays: 7,
      now: NOW,
    });
    // 0.85 - 0.18 (done) - 0.15 (stale) = 0.52
    expect(res.score).toBe(0.52);
  });
});

describe('RouterEngine', () => {
  const config = AppConfigSchema.parse({});

  it('short-circuits explicit #s01 without calling LLM', async () => {
    let called = false;
    const engine = new RouterEngine(config, {
      label: 'never',
      async completeJson() {
        called = true;
        return {};
      },
    });

    const decision = await engine.route({
      prompt: '#s01 再加一个 refresh 失败重试用例',
      workspaces,
      sessions,
      now: NOW,
    });

    expect(called).toBe(false);
    expect(decision.action).toBe('reuse');
    expect(decision.sessionId).toBe('s01');
    expect(decision.confidence).toBe(1);
    expect(decision.needsClarification).toBe(false);
  });

  it('upgrades reuse to carry_over when session hits turn limit', async () => {
    const engine = new RouterEngine(
      config,
      mockLlm({
        workspaceId: 'deskdrop',
        action: 'reuse',
        sessionId: 's02',
        matchStrength: 'exact',
        ambiguity: 'none',
        evidence: ['same_topic'],
        reason: '继续传输层重构',
        suggestedTitle: '传输层重构（续）',
        runnerUp: null,
      }),
    );

    const decision = await engine.route({
      prompt: '把 deskdrop 传输层分片校验再优化一下',
      workspaces,
      sessions,
      now: NOW,
    });

    expect(decision.action).toBe('carry_over');
    expect(decision.sourceSessionId).toBe('s02');
    expect(decision.sessionId).toBeNull();
    expect(decision.needsClarification).toBe(false);
  });

  it('triggers clarify and builds candidates when confidence is below threshold', async () => {
    const engine = new RouterEngine(
      config,
      mockLlm({
        workspaceId: 'api-fingerprint-console',
        action: 'reuse',
        sessionId: 's01',
        matchStrength: 'moderate',
        ambiguity: 'high',
        evidence: ['generic_keyword'],
        reason: '两处均涉及登录逻辑',
        suggestedTitle: '修复登录报错',
        runnerUp: {
          workspaceId: 'deskdrop',
          sessionId: null,
          matchStrength: 'moderate',
          reason: '近期刚改过 login pin',
        },
      }),
    );

    const decision = await engine.route({
      prompt: '把登录报错修一下',
      workspaces,
      sessions,
      now: NOW,
    });

    expect(decision.action).toBe('clarify');
    expect(decision.needsClarification).toBe(true);
    expect(decision.confidence).toBeLessThan(0.8);
    expect(decision.candidates.length).toBeGreaterThanOrEqual(2);
    expect(decision.candidates.some((c) => c.workspaceId === 'deskdrop')).toBe(true);
  });

  it('accepts nullable suggestedTitle and evidence from LLM output', async () => {
    const engine = new RouterEngine(
      config,
      mockLlm({
        workspaceId: 'api-fingerprint-console',
        action: 'reuse',
        sessionId: 's01',
        matchStrength: 'exact',
        ambiguity: 'none',
        evidence: null,
        reason: '延续 JWT 排查',
        suggestedTitle: null,
        runnerUp: null,
      }),
    );

    const decision = await engine.route({
      prompt: '把 src/auth/token.ts 的刷新锁再加个重试日志',
      workspaces,
      sessions,
      now: NOW,
    });

    expect(decision.action).toBe('reuse');
    expect(decision.sessionId).toBe('s01');
    expect(decision.suggestedTitle).toBe('新任务');
  });

  it('prioritizes mentioned workspaces and their sessions ahead of Layer 1 truncation', async () => {
    const manyWorkspaces: WorkspaceProfile[] = Array.from({ length: 25 }, (_, i) => ({
      id: `ws-${String(i + 1).padStart(2, '0')}`,
      name: `ws-${String(i + 1).padStart(2, '0')}`,
      path: `/tmp/ws-${i + 1}`,
      aliases: [],
      description: `Workspace ${i + 1}`,
      techStack: ['TypeScript'],
      gitBranch: 'main',
      recentCommits: [],
      recentPaths: [],
      lastModifiedAt: NOW.toISOString(),
      scannedAt: NOW.toISOString(),
    }));
    const manySessions: SessionCard[] = Array.from({ length: 20 }, (_, i) => ({
      id: `s${String(i + 10).padStart(2, '0')}`,
      seq: i + 10,
      externalSessionId: `ext-${i + 10}`,
      adapter: 'pi',
      workspaceId: `ws-${String(i + 6).padStart(2, '0')}`,
      title: `任务 ${i + 1}`,
      summary: '进度正常',
      touchedModules: [],
      status: 'active',
      runState: 'idle',
      turnCount: 3,
      createdAt: NOW.toISOString(),
      // 让 ws-23 对应的会话刻意比前面更早，测试置顶保留
      lastActiveAt:
        i + 6 === 23 ? '2026-11-26T00:00:00.000Z' : '2026-11-27T09:50:00.000Z',
    }));

    let capturedUserPrompt = '';
    const engine = new RouterEngine(config, {
      label: 'capture',
      async completeJson(_sys, user) {
        capturedUserPrompt = user;
        return {
          workspaceId: 'ws-23',
          action: 'reuse',
          sessionId: 's27',
          matchStrength: 'exact',
          ambiguity: 'none',
          evidence: ['ws_mention'],
          reason: '命中 ws-23',
          suggestedTitle: null,
          runnerUp: null,
        };
      },
    });

    const decision = await engine.route({
      prompt: '帮我更新一下 ws-23 的配置项',
      workspaces: manyWorkspaces,
      sessions: manySessions,
      now: NOW,
    });

    expect(capturedUserPrompt).toContain('"id": "ws-23"');
    expect(capturedUserPrompt).toContain('"workspaceId": "ws-23"');
    expect(decision.workspaceId).toBe('ws-23');
    expect(decision.action).toBe('reuse');
    expect(decision.sessionId).toBe('s27');
  });

  it('uses Layer 0.5 DecisionModel fast-path on high-confidence reuse without calling LLM', async () => {
    let llmCalled = false;
    const engine = new RouterEngine(
      config,
      {
        label: 'never',
        async completeJson() {
          llmCalled = true;
          return {};
        },
      },
      undefined,
      {
        label: 'systemone:decision-model-preview',
        async decide() {
          return {
            model: 'decision-model-preview',
            latency_ms: 40,
            answers: {
              workspace: {
                type: 'choice',
                choice: 'api-fingerprint-console',
                confidence: 0.96,
                probabilities: { 'api-fingerprint-console': 0.98, deskdrop: 0.01, __clarify__: 0.01 },
              },
              target_session: {
                type: 'choice',
                choice: 's01',
                confidence: 0.9,
                probabilities: { s01: 0.91, __new__: 0.08, __clarify__: 0.01 },
              },
              is_ambiguous: { type: 'noul', noul: 0.05 },
            },
          };
        },
      },
    );

    const decision = await engine.route({
      prompt: '把刚才的 JWT 刷新并发锁再检查一下',
      workspaces,
      sessions,
      now: NOW,
    });

    expect(llmCalled).toBe(false);
    expect(decision.source).toBe('decision');
    expect(decision.workspaceId).toBe('api-fingerprint-console');
    expect(decision.action).toBe('reuse');
    expect(decision.sessionId).toBe('s01');
  });

  it('falls back to LLM with DecisionModel Top-K workspaces prioritized and tolerates pre-router errors', async () => {
    const manyWorkspaces: WorkspaceProfile[] = Array.from({ length: 25 }, (_, i) => ({
      id: `ws-${String(i + 1).padStart(2, '0')}`,
      name: `ws-${String(i + 1).padStart(2, '0')}`,
      path: `/tmp/ws-${i + 1}`,
      aliases: [],
      description: `Workspace ${i + 1}`,
      techStack: ['TypeScript'],
      gitBranch: 'main',
      recentCommits: [],
      recentPaths: [],
      lastModifiedAt: NOW.toISOString(),
      scannedAt: NOW.toISOString(),
    }));

    // 1) 未命中快通道护栏时：把 Top-K 候选题 ws-24 置顶传给 LLM
    let capturedPrompt = '';
    const engineWithFallback = new RouterEngine(
      config,
      {
        label: 'mock-llm',
        async completeJson(_sys, user) {
          capturedPrompt = user;
          return {
            workspaceId: 'ws-24',
            action: 'new',
            sessionId: null,
            matchStrength: 'strong',
            ambiguity: 'none',
            evidence: ['stack'],
            reason: '命中 ws-24',
            suggestedTitle: '新任务',
            runnerUp: null,
          };
        },
      },
      undefined,
      {
        label: 'systemone:decision-model-preview',
        async decide() {
          return {
            model: 'decision-model-preview',
            answers: {
              workspace: {
                type: 'choice',
                choice: 'ws-24',
                confidence: 0.72,
                probabilities: { 'ws-24': 0.72, 'ws-01': 0.2, __clarify__: 0.08 },
              },
              is_ambiguous: { type: 'noul', noul: 0.25 },
            },
          };
        },
      },
    );

    const fallbackDecision = await engineWithFallback.route({
      prompt: '处理某个未点名但特征指向后端的任务',
      workspaces: manyWorkspaces,
      sessions: [],
      now: NOW,
    });
    expect(capturedPrompt).toContain('"id": "ws-24"');
    expect(fallbackDecision.source).toBe('llm');
    expect(fallbackDecision.workspaceId).toBe('ws-24');

    // 2) 预路由抛出异常时静默降级至 LLM，不影响正常路由
    const engineOnError = new RouterEngine(
      config,
      mockLlm({
        workspaceId: 'deskdrop',
        action: 'new',
        sessionId: null,
        matchStrength: 'strong',
        ambiguity: 'none',
        evidence: [],
        reason: 'LLM 兜底成功',
        suggestedTitle: '兜底任务',
        runnerUp: null,
      }),
      undefined,
      {
        label: 'systemone:broken',
        async decide() {
          throw new Error('429 rate limited');
        },
      },
    );

    const recovered = await engineOnError.route({
      prompt: '给 deskdrop 写个新脚本',
      workspaces,
      sessions,
      now: NOW,
    });
    expect(recovered.source).toBe('llm');
    expect(recovered.workspaceId).toBe('deskdrop');
  });

  it('uses Layer 0.5 fast-path for moderate-confidence session reuse and alias-anchored new tasks', async () => {
    let llmCalled = false;
    const engine = new RouterEngine(
      config,
      {
        label: 'never',
        async completeJson() {
          llmCalled = true;
          return {};
        },
      },
      undefined,
      {
        label: 'systemone:decision-model-preview',
        async decide(payload) {
          const state = payload.state as { userPrompt: string };
          if (state.userPrompt.includes('refresh')) {
            return {
              model: 'decision-model-preview',
              answers: {
                workspace: {
                  type: 'choice',
                  choice: 'api-fingerprint-console',
                  confidence: 0.84,
                  probabilities: { 'api-fingerprint-console': 0.84, deskdrop: 0.04 },
                },
                target_session: {
                  type: 'choice',
                  choice: 's01',
                  confidence: 0.55,
                  probabilities: { s01: 0.55, __new__: 0.4 },
                },
                is_ambiguous: { type: 'noul', noul: 0.1 },
              },
            };
          }
          return {
            model: 'decision-model-preview',
            answers: {
              workspace: {
                type: 'choice',
                choice: 'api-fingerprint-console',
                confidence: 0.86,
                probabilities: { 'api-fingerprint-console': 0.86, deskdrop: 0.05 },
              },
              target_session: {
                type: 'choice',
                choice: '__new__',
                confidence: 0.68,
                probabilities: { __new__: 0.68, s01: 0.25 },
              },
              is_ambiguous: { type: 'noul', noul: 0.05 },
            },
          };
        },
      },
    );

    const reuseDecision = await engine.route({
      prompt: '把 token refresh 失败重试补一下',
      workspaces,
      sessions,
      now: NOW,
    });
    expect(reuseDecision.source).toBe('decision');
    expect(reuseDecision.action).toBe('reuse');
    expect(reuseDecision.sessionId).toBe('s01');

    const aliasNewDecision = await engine.route({
      prompt: '给 fingerprint 控制台加一个代理检测开关',
      workspaces,
      sessions,
      now: NOW,
    });
    expect(aliasNewDecision.source).toBe('decision');
    expect(aliasNewDecision.workspaceId).toBe('api-fingerprint-console');
    expect(aliasNewDecision.action).toBe('new');
    expect(llmCalled).toBe(false);
  });

  it('uses Layer 0.5 fast-path for anchor-free high-confidence semantic new tasks', async () => {
    let llmCalled = false;
    const engine = new RouterEngine(
      config,
      {
        label: 'never',
        async completeJson() {
          llmCalled = true;
          return {};
        },
      },
      undefined,
      {
        label: 'systemone:decision-model-preview',
        async decide() {
          return {
            model: 'decision-model-preview',
            answers: {
              workspace: {
                type: 'choice',
                choice: 'deskdrop',
                confidence: 0.97,
                probabilities: { deskdrop: 0.97, 'api-fingerprint-console': 0.01 },
              },
              target_session: {
                type: 'choice',
                choice: '__new__',
                confidence: 0.9,
                probabilities: { __new__: 0.9, s02: 0.08 },
              },
              is_ambiguous: { type: 'noul', noul: 0.05 },
            },
          };
        },
      },
    );

    const decision = await engine.route({
      prompt: '给 WebRTC 传输层写一个 macOS 打包签名脚本',
      workspaces,
      sessions,
      now: NOW,
    });
    expect(llmCalled).toBe(false);
    expect(decision.source).toBe('decision');
    expect(decision.workspaceId).toBe('deskdrop');
    expect(decision.action).toBe('new');
  });

  it('falls back to LLM on borderline anchor-free new tasks or deictic references', async () => {
    let llmCalls = 0;
    const engine = new RouterEngine(
      config,
      {
        label: 'fallback-llm',
        async completeJson() {
          llmCalls += 1;
          return {
            workspaceId: null,
            action: 'clarify',
            sessionId: null,
            matchStrength: 'weak',
            ambiguity: 'high',
            evidence: [],
            reason: '需要用户澄清',
            suggestedTitle: null,
            runnerUp: null,
          };
        },
      },
      undefined,
      {
        label: 'systemone:decision-model-preview',
        async decide() {
          return {
            model: 'decision-model-preview',
            answers: {
              workspace: {
                type: 'choice',
                choice: 'deskdrop',
                confidence: 0.94,
                probabilities: { deskdrop: 0.94, 'api-fingerprint-console': 0.03 },
              },
              target_session: {
                type: 'choice',
                choice: '__new__',
                confidence: 0.92,
                probabilities: { __new__: 0.92, s02: 0.05 },
              },
              is_ambiguous: { type: 'noul', noul: 0.06 },
            },
          };
        },
      },
    );

    // 1) 未达到无锚点阈值 0.95/0.94（例如类似 sim-15 的 0.94/0.91）应回退给 LLM
    const borderline = await engine.route({
      prompt: '优化一下页面 Vite 打包体积',
      workspaces,
      sessions,
      now: NOW,
    });
    expect(borderline.source).toBe('llm');

    // 2) 含指代词（“再改一下”）即使语义高分也应回退给 LLM，防止误新建
    const deictic = await engine.route({
      prompt: '再改一下刚才的页面样式',
      workspaces,
      sessions,
      now: NOW,
    });
    expect(deictic.source).toBe('llm');
    expect(llmCalls).toBe(2);
  });

  it('enforces multi-session confidence tier and respects config.decisionPreRouter.fastPath overrides', async () => {
    const multiSessions: SessionCard[] = [
      ...sessions,
      {
        id: 's03',
        seq: 3,
        externalSessionId: 'ext-3',
        adapter: 'pi',
        workspaceId: 'api-fingerprint-console',
        title: '指纹导入导出',
        summary: '处理 CSV 导入校验',
        touchedModules: ['src/import.ts'],
        status: 'active',
        runState: 'idle',
        turnCount: 2,
        createdAt: '2026-11-27T08:00:00.000Z',
        lastActiveAt: '2026-11-27T09:40:00.000Z',
      },
    ];

    let llmCalls = 0;
    let mockSessConf = 0.81;
    const mockDecision = {
      label: 'systemone:decision-model-preview',
      async decide() {
        return {
          model: 'decision-model-preview',
          answers: {
            workspace: {
              type: 'choice' as const,
              choice: 'api-fingerprint-console',
              confidence: 0.99,
              probabilities: { 'api-fingerprint-console': 0.99, deskdrop: 0.01 },
            },
            target_session: {
              type: 'choice' as const,
              choice: '__new__',
              confidence: mockSessConf,
              probabilities: { __new__: mockSessConf, s01: 0.1 },
            },
            is_ambiguous: { type: 'noul' as const, noul: 0.02 },
          },
        };
      },
    };
    const fallbackLlm: RouterLlmClient = {
      label: 'fallback',
      async completeJson() {
        llmCalls += 1;
        return {
          workspaceId: null,
          action: 'clarify',
          sessionId: null,
          matchStrength: 'weak',
          ambiguity: 'high',
          evidence: [],
          reason: '多会话待确认',
          suggestedTitle: null,
          runnerUp: null,
        };
      },
    };

    const defaultEngine = new RouterEngine(config, fallbackLlm, undefined, mockDecision);

    // 多活跃会话且 sessConf=0.81 (<0.90)：拦回 LLM 防歧义误派
    const blockedMulti = await defaultEngine.route({
      prompt: 'api-fingerprint-console 的超时改成 10 秒吧',
      workspaces,
      sessions: multiSessions,
      now: NOW,
    });
    expect(blockedMulti.source).toBe('llm');
    expect(llmCalls).toBe(1);

    // 多活跃会话且 sessConf=0.95 (>=0.90)：直派 Layer 0.5
    mockSessConf = 0.95;
    const passedMulti = await defaultEngine.route({
      prompt: 'api-fingerprint-console 新加一个代理池健康巡检页面',
      workspaces,
      sessions: multiSessions,
      now: NOW,
    });
    expect(passedMulti.source).toBe('decision');
    expect(passedMulti.action).toBe('new');
    expect(llmCalls).toBe(1);

    // 通过配置关闭 allowSemanticNewWithoutAnchor 后，无锚点语义请求应回退至 LLM
    const strictCfg = AppConfigSchema.parse({
      decisionPreRouter: {
        fastPath: { allowSemanticNewWithoutAnchor: false },
      },
    });
    const strictEngine = new RouterEngine(strictCfg, fallbackLlm, undefined, mockDecision);
    const blockedNoAnchor = await strictEngine.route({
      prompt: '给指纹管理加一个新导出格式',
      workspaces,
      sessions: [],
      now: NOW,
    });
    expect(blockedNoAnchor.source).toBe('llm');
    expect(llmCalls).toBe(2);
  });
});
