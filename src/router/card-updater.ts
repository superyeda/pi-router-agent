import type { SessionCard, SessionStatus } from '../store/session-repo.js';
import type { RouterLlmClient } from './llm-client.js';
import { buildCardUpdateSystemPrompt, buildCardUpdateUserPrompt } from './prompt-builder.js';
import { CardUpdateOutputSchema } from './types.js';

export interface CardUpdateInput {
  session: SessionCard;
  userPrompt: string;
  assistantReply: string;
  observedFiles: string[];
}

export interface CardUpdatePatch {
  title: string;
  summary: string;
  status: SessionStatus;
  touchedModules: string[];
}

export function fallbackCardUpdate(input: CardUpdateInput): CardUpdatePatch {
  const replyLine = input.assistantReply
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  const promptLine = input.userPrompt.replace(/\s+/g, ' ').trim().slice(0, 50);

  return {
    title: input.session.title || promptLine.slice(0, 16) || '新任务',
    summary: replyLine ? `${promptLine} → ${replyLine}`.slice(0, 160) : promptLine,
    status: 'active',
    touchedModules: Array.from(
      new Set([...input.session.touchedModules, ...input.observedFiles]),
    ).slice(-12),
  };
}

export async function generateSessionCardUpdate(
  llmClient: RouterLlmClient | null,
  input: CardUpdateInput,
): Promise<CardUpdatePatch> {
  if (!llmClient) {
    return fallbackCardUpdate(input);
  }

  try {
    const raw = await llmClient.completeJson(
      buildCardUpdateSystemPrompt(),
      buildCardUpdateUserPrompt({
        previousTitle: input.session.title,
        previousSummary: input.session.summary,
        previousModules: input.session.touchedModules,
        userPrompt: input.userPrompt,
        assistantReply: input.assistantReply,
        observedFiles: input.observedFiles,
      }),
    );

    const parsed = CardUpdateOutputSchema.safeParse(raw);
    if (!parsed.success) {
      return fallbackCardUpdate(input);
    }

    return {
      title: parsed.data.title,
      summary: parsed.data.summary,
      status: parsed.data.status,
      touchedModules: Array.from(
        new Set([...parsed.data.touchedModules, ...input.observedFiles]),
      ).slice(-12),
    };
  } catch {
    // 摘要刷新属于辅助增强，失败时优雅降级为规则摘要，绝不阻断主流程
    return fallbackCardUpdate(input);
  }
}
