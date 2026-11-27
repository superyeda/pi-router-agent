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
});
