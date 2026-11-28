import { z } from 'zod';

export const MatchStrengthSchema = z.enum(['exact', 'strong', 'moderate', 'weak']);
export type MatchStrength = z.infer<typeof MatchStrengthSchema>;

export const AmbiguityLevelSchema = z.enum(['none', 'minor', 'high']);
export type AmbiguityLevel = z.infer<typeof AmbiguityLevelSchema>;

export const RunnerUpSchema = z.object({
  workspaceId: z.string().nullable().default(null),
  sessionId: z.string().nullable().default(null),
  matchStrength: MatchStrengthSchema,
  reason: z.string().nullable().optional().transform((v) => v ?? ''),
});
export type RunnerUp = z.infer<typeof RunnerUpSchema>;

export const LlmRoutingOutputSchema = z.object({
  workspaceId: z.string().nullable(),
  action: z.enum(['reuse', 'new', 'clarify']),
  sessionId: z.string().nullable().default(null),
  matchStrength: MatchStrengthSchema,
  ambiguity: AmbiguityLevelSchema.default('none'),
  evidence: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
  reason: z.string().min(1),
  suggestedTitle: z.string().nullable().optional().transform((v) => v?.trim() || '新任务'),
  runnerUp: RunnerUpSchema.nullable().default(null),
});
export type LlmRoutingOutput = z.infer<typeof LlmRoutingOutputSchema>;

export const CardUpdateOutputSchema = z.object({
  title: z.string().min(1).max(60),
  summary: z.string().min(1).max(200),
  status: z.enum(['active', 'waiting', 'done']).default('active'),
  touchedModules: z.array(z.string()).default([]),
});
export type CardUpdateOutput = z.infer<typeof CardUpdateOutputSchema>;

export interface RoutingCandidate {
  workspaceId: string;
  action: 'reuse' | 'new' | 'carry_over';
  sessionId: string | null;
  label: string;
  hint: string;
}

export interface RoutingDecision {
  workspaceId: string | null;
  action: 'reuse' | 'new' | 'carry_over' | 'clarify';
  sessionId: string | null;
  sourceSessionId: string | null;
  confidence: number;
  confidenceBreakdown: string;
  reason: string;
  suggestedTitle: string;
  needsClarification: boolean;
  candidates: RoutingCandidate[];
  cleanedPrompt: string;
  source: 'explicit' | 'decision' | 'llm';
}
