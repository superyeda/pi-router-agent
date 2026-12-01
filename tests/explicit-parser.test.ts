import { describe, expect, it } from 'vitest';
import { parseExplicitSignals } from '../src/router/explicit-parser.js';
import type { SessionCard } from '../src/store/session-repo.js';
import type { WorkspaceProfile } from '../src/store/workspace-repo.js';

const workspaces: WorkspaceProfile[] = [
  {
    id: 'api-fingerprint-console',
    name: 'api-fingerprint-console',
    path: '/tmp/api-fingerprint-console',
    aliases: ['fingerprint', 'console'],
    description: 'API fingerprint console',
    techStack: ['TypeScript'],
    gitBranch: 'main',
    recentCommits: [],
    recentPaths: [],
    lastModifiedAt: '2026-11-27T10:00:00.000Z',
    scannedAt: '2026-11-27T10:00:00.000Z',
  },
  {
    id: 'deskdrop',
    name: 'deskdrop',
    path: '/tmp/deskdrop',
    aliases: [],
    description: 'LAN file drop tool',
    techStack: ['Node.js'],
    gitBranch: 'main',
    recentCommits: [],
    recentPaths: [],
    lastModifiedAt: '2026-11-27T10:00:00.000Z',
    scannedAt: '2026-11-27T10:00:00.000Z',
  },
];

const sessions: SessionCard[] = [
  {
    id: 's01',
    seq: 1,
    externalSessionId: 'uuid-1',
    adapter: 'pi',
    workspaceId: 'api-fingerprint-console',
    title: '修复登录鉴权',
    summary: '正在排查 JWT 过期',
    touchedModules: ['src/auth.ts'],
    status: 'active',
    runState: 'idle',
    turnCount: 2,
    createdAt: '2026-11-27T09:00:00.000Z',
    lastActiveAt: '2026-11-27T09:55:00.000Z',
  },
];

describe('explicit-parser (Layer 0)', () => {
  it('parses @workspace alias and #new prefix cleanly', () => {
    const res = parseExplicitSignals('@fingerprint #new 加一个限流中间件', workspaces, sessions);
    expect(res.explicitWorkspace?.id).toBe('api-fingerprint-console');
    expect(res.forceNew).toBe(true);
    expect(res.cleanedPrompt).toBe('加一个限流中间件');
  });

  it('parses explicit #s01 session override', () => {
    const res = parseExplicitSignals('#s01 顺便补个刷新单测', workspaces, sessions);
    expect(res.explicitSession?.id).toBe('s01');
    expect(res.cleanedPrompt).toBe('顺便补个刷新单测');
  });

  it('detects natural language new-session and continue-recent signals', () => {
    const r1 = parseExplicitSignals('新开一个会话，帮我优化 deskdrop 的拖拽动画', workspaces, sessions);
    expect(r1.forceNew).toBe(true);
    expect(r1.mentionedWorkspaces.map((w) => w.id)).toEqual(['deskdrop']);

    const r2 = parseExplicitSignals('继续刚才那个任务，把边界条件测一下', workspaces, sessions);
    expect(r2.continueRecent).toBe(true);
    expect(r2.hasDeicticReference).toBe(true);
  });

  it('hoists inline /skill:name command to the start of cleanedPrompt', () => {
    const res = parseExplicitSignals(
      '@fingerprint 帮我用 /skill:grill-me 梳理认证设计',
      workspaces,
      sessions,
    );
    expect(res.explicitWorkspace?.id).toBe('api-fingerprint-console');
    expect(res.cleanedPrompt).toBe('/skill:grill-me 帮我用 梳理认证设计');
  });
});
