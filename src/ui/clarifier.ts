import * as p from '@clack/prompts';
import pc from 'picocolors';
import type { RoutingCandidate, RoutingDecision } from '../router/types.js';
import type { SessionCard } from '../store/session-repo.js';
import type { WorkspaceProfile } from '../store/workspace-repo.js';

const PICK_OTHER_VALUE = '__other_workspace__';

export async function promptClarification(
  decision: RoutingDecision,
  workspaces: WorkspaceProfile[],
): Promise<RoutingCandidate | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    const hint = decision.candidates.map((c) => `  - ${c.label}`).join('\n');
    throw new Error(
      `路由存在歧义（置信度 ${decision.confidence}：${decision.reason}），当前为非交互终端，请使用 @项目名 或 #sXX 重新指定。\n候选:\n${hint}`,
    );
  }

  const options = decision.candidates.map((c, idx) => ({
    value: String(idx),
    label: c.label,
    hint: c.hint || undefined,
  }));

  options.push({
    value: PICK_OTHER_VALUE,
    label: '选择其他工作区新建会话...',
    hint: `共 ${workspaces.length} 个工作区`,
  });

  const selected = await p.select({
    message: `${pc.yellow('路由存在歧义')} (${decision.confidence.toFixed(2)} · ${decision.reason})，请选择目标：`,
    options,
  });

  if (p.isCancel(selected)) {
    return null;
  }

  if (selected === PICK_OTHER_VALUE) {
    const wsId = await p.select({
      message: '选择目标工作区（将新建会话）：',
      options: workspaces.map((ws) => ({
        value: ws.id,
        label: ws.id,
        hint: ws.description.slice(0, 50) || ws.path,
      })),
    });

    if (p.isCancel(wsId)) return null;
    return {
      workspaceId: String(wsId),
      action: 'new',
      sessionId: null,
      label: `${wsId} | 新建会话`,
      hint: '',
    };
  }

  return decision.candidates[Number(selected)] ?? null;
}

export async function promptFixTarget(
  originalPrompt: string,
  workspaces: WorkspaceProfile[],
  sessions: SessionCard[],
): Promise<RoutingCandidate | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('--fix 需要在交互式终端中运行');
  }

  const candidates: RoutingCandidate[] = [];
  for (const s of sessions.slice(0, 8)) {
    candidates.push({
      workspaceId: s.workspaceId,
      action: 'reuse',
      sessionId: s.id,
      label: `${s.workspaceId} | 复用 #${s.id} ${s.title}`,
      hint: s.summary.slice(0, 45),
    });
  }
  for (const ws of workspaces) {
    candidates.push({
      workspaceId: ws.id,
      action: 'new',
      sessionId: null,
      label: `${ws.id} | 新建会话`,
      hint: ws.description.slice(0, 45),
    });
  }

  const selected = await p.select({
    message: `纠偏重派「${originalPrompt.slice(0, 40)}」，请选择正确目标：`,
    options: candidates.map((c, idx) => ({
      value: String(idx),
      label: c.label,
      hint: c.hint || undefined,
    })),
  });

  if (p.isCancel(selected)) return null;
  return candidates[Number(selected)] ?? null;
}
