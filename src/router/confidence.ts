import type { SessionCard } from '../store/session-repo.js';
import type { LlmRoutingOutput, MatchStrength } from './types.js';

const STRENGTH_BASE: Record<MatchStrength, number> = {
  exact: 0.95,
  strong: 0.85,
  moderate: 0.65,
  weak: 0.35,
};

const STRENGTH_RANK: Record<MatchStrength, number> = {
  weak: 1,
  moderate: 2,
  strong: 3,
  exact: 4,
};

export interface ConfidenceContext {
  llmOutput: LlmRoutingOutput;
  targetSession: SessionCard | null;
  hasDeicticReference: boolean;
  uniqueMentionedWorkspaceId: string | null;
  staleSessionDays: number;
  now?: Date;
}

export interface ConfidenceResult {
  score: number;
  breakdown: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeConfidence(ctx: ConfidenceContext): ConfidenceResult {
  const { llmOutput, targetSession, hasDeicticReference, uniqueMentionedWorkspaceId } = ctx;
  const now = ctx.now ?? new Date();
  const parts: string[] = [];

  let score = STRENGTH_BASE[llmOutput.matchStrength];
  parts.push(`base(${llmOutput.matchStrength})=${score.toFixed(2)}`);

  // 1. 显式 clarify 直接限制最高分
  if (llmOutput.action === 'clarify' || !llmOutput.workspaceId) {
    score = Math.min(score, 0.55);
    parts.push('llm_clarify<=0.55');
  }

  // 2. 歧义等级扣分
  if (llmOutput.ambiguity === 'high') {
    score -= 0.3;
    parts.push('ambiguity(high)=-0.30');
  } else if (llmOutput.ambiguity === 'minor') {
    score -= 0.1;
    parts.push('ambiguity(minor)=-0.10');
  }

  // 3. Top-2 竞争度 (Margin) 扣分
  const runnerUp = llmOutput.runnerUp;
  const isDistinctRunnerUp =
    runnerUp !== null &&
    (runnerUp.workspaceId !== llmOutput.workspaceId ||
      runnerUp.sessionId !== llmOutput.sessionId);

  if (runnerUp && isDistinctRunnerUp) {
    const primaryRank = STRENGTH_RANK[llmOutput.matchStrength];
    const runnerRank = STRENGTH_RANK[runnerUp.matchStrength];

    if (runnerRank >= primaryRank) {
      score -= 0.25;
      parts.push(`margin_tie(${runnerUp.matchStrength})=-0.25`);
    } else if (runnerRank === primaryRank - 1 && llmOutput.matchStrength !== 'exact') {
      score -= 0.08;
      parts.push(`margin_close(${runnerUp.matchStrength})=-0.08`);
    }
  }

  // 4. 精确命中唯一工作区名加权
  if (uniqueMentionedWorkspaceId && llmOutput.workspaceId === uniqueMentionedWorkspaceId) {
    score += 0.05;
    parts.push('unique_ws_mention=+0.05');
  }

  // 5. 复用 Session 时的时间衰减与近期活跃加权
  if (llmOutput.action === 'reuse' && targetSession) {
    if (targetSession.status === 'done' || targetSession.status === 'archived') {
      score -= 0.18;
      parts.push(`session_${targetSession.status}=-0.18`);
    }

    const ageMs = Math.max(0, now.getTime() - Date.parse(targetSession.lastActiveAt));
    const ageDays = ageMs / (24 * 60 * 60 * 1000);
    const ageMinutes = ageMs / (60 * 1000);

    if (ageDays > ctx.staleSessionDays) {
      score -= 0.15;
      parts.push(`stale(${Math.floor(ageDays)}d)=-0.15`);
    } else if (ageMinutes <= 15 && hasDeicticReference) {
      score += 0.1;
      parts.push('recent_deictic=+0.10');
    }
  }

  const finalScore = Number(clamp(score, 0, 1).toFixed(2));
  return {
    score: finalScore,
    breakdown: parts.join(', '),
  };
}
