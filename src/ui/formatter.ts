import pc from 'picocolors';
import type { JobManagerStats } from '../app/job-manager.js';
import type { RoutingDecision } from '../router/types.js';
import type { JobRecord } from '../store/job-repo.js';
import type { SessionCard } from '../store/session-repo.js';
import type { WorkspaceProfile } from '../store/workspace-repo.js';

export function formatRelativeTime(iso: string, now = new Date()): string {
  const diffMs = Math.max(0, now.getTime() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins}分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}小时前`;
  return `${Math.floor(hours / 24)}天前`;
}

export function formatRoutingReceipt(
  decision: RoutingDecision,
  session: SessionCard | null,
  workspace: WorkspaceProfile,
  verbose = false,
): string {
  const actionLabel =
    decision.action === 'reuse'
      ? pc.green(`复用 #${session?.id ?? decision.sessionId}`)
      : decision.action === 'carry_over'
        ? pc.yellow(`延续 #${decision.sourceSessionId} → #${session?.id ?? 'new'}`)
        : pc.cyan(`新建 #${session?.id ?? 'new'}`);

  const titlePart = session?.title ? ` ${session.title}` : '';
  const confText = pc.dim(`(${decision.confidence.toFixed(2)} · ${decision.reason})`);
  const line = `${pc.bold(pc.blue('→'))} [${pc.bold(workspace.id)} | ${actionLabel}${titlePart}] ${confText}`;

  if (verbose) {
    return `${line}\n  ${pc.dim(`校准明细: ${decision.confidenceBreakdown}`)}`;
  }
  return line;
}

export function formatSessionTable(sessions: SessionCard[]): string {
  if (sessions.length === 0) {
    return pc.dim('暂无会话记录。直接运行 ra "你的需求" 即可开始。');
  }

  const lines: string[] = [];
  for (const s of sessions) {
    const statusBadge =
      s.status === 'active'
        ? pc.green('active')
        : s.status === 'waiting'
          ? pc.yellow('waiting')
          : s.status === 'done'
            ? pc.blue('done')
            : pc.dim('archived');
    const lockTag = s.runState === 'running' ? pc.red(' [running]') : '';
    lines.push(
      `${pc.bold(pc.cyan(`#${s.id}`))} ${pc.bold(s.workspaceId)} · ${s.title} ${pc.dim(`[${s.turnCount}轮 | ${formatRelativeTime(s.lastActiveAt)}]`)} ${statusBadge}${lockTag}`,
    );
    if (s.summary) {
      lines.push(`    ${pc.dim(s.summary)}`);
    }
  }
  return lines.join('\n');
}

export function formatWorkspaceTable(workspaces: WorkspaceProfile[]): string {
  if (workspaces.length === 0) {
    return pc.dim('尚未添加任何工作区。请运行 ra ws add <目录>（或在项目目录中运行 ra ws add .）添加。');
  }

  const lines: string[] = [];
  for (const ws of workspaces) {
    const stack = ws.techStack.length > 0 ? pc.dim(`[${ws.techStack.join(', ')}]`) : '';
    const branch = ws.gitBranch ? pc.magenta(`(${ws.gitBranch})`) : '';
    lines.push(`${pc.bold(ws.id)} ${branch} ${stack}`);
    if (ws.description) {
      lines.push(`    ${pc.dim(ws.description)}`);
    }
    if (ws.recentCommits.length > 0) {
      lines.push(`    ${pc.dim(`近期提交: ${ws.recentCommits[0]}`)}`);
    }
  }
  return lines.join('\n');
}

export function formatJobTable(jobs: JobRecord[]): string {
  if (jobs.length === 0) {
    return pc.dim('暂无后台任务记录。');
  }

  const lines: string[] = [];
  for (const j of jobs) {
    const badge =
      j.status === 'running'
        ? pc.yellow('running')
        : j.status === 'queued'
          ? pc.cyan('queued')
          : j.status === 'completed'
            ? pc.green('done')
            : pc.red('failed');
    lines.push(
      `${pc.bold(j.id)} ${badge} ${pc.cyan(`#${j.sessionId}`)} ${pc.bold(j.workspaceId)} ${pc.dim(`(${formatRelativeTime(j.createdAt)})`)}`,
    );
    lines.push(`    ${pc.dim(`需求: ${j.prompt.slice(0, 70)}`)}`);
    if (j.status === 'completed' && j.replyPreview) {
      lines.push(`    ${pc.dim(`结果: ${j.replyPreview.slice(0, 100)}`)}`);
    } else if (j.status === 'failed' && j.errorMessage) {
      lines.push(`    ${pc.red(`错误: ${j.errorMessage.slice(0, 100)}`)}`);
    }
  }
  return lines.join('\n');
}

export function formatStatusBar(stats: JobManagerStats, routingCount: number, streamTarget: string | null): string {
  const parts: string[] = [];
  if (routingCount > 0) {
    parts.push(`路由中:${routingCount}`);
  }
  if (stats.running.length > 0) {
    const brief = stats.running.map((r) => `#${r.sessionId} ${r.workspaceId}`).join(', ');
    parts.push(`运行中:${stats.running.length} (${brief})`);
  } else {
    parts.push('运行中:0');
  }
  if (stats.queued.length > 0) {
    parts.push(`排队:${stats.queued.length}`);
  }
  parts.push(`已完成:${stats.completedCount}`);
  if (stats.failedCount > 0) {
    parts.push(`失败:${stats.failedCount}`);
  }
  if (streamTarget) {
    parts.push(`流式展开:${streamTarget}`);
  }
  parts.push('/jobs /show /ls /help');
  return parts.join(' | ');
}

