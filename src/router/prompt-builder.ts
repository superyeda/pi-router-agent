import type { SessionCard } from '../store/session-repo.js';
import type { WorkspaceProfile } from '../store/workspace-repo.js';

export interface RoutingPromptInput {
  userPrompt: string;
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  hintWorkspaceId?: string | null;
  forceNew?: boolean;
  now?: Date;
}

function formatAge(iso: string, now: Date): string {
  const diffMs = Math.max(0, now.getTime() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function buildRoutingSystemPrompt(): string {
  return [
    '你是一个高精度的轻量路由决策器（Router-Agent）。',
    '任务：根据用户的自然语言需求、工作区画像列表和活跃 Session 状态卡，判断：',
    '1. 需求属于哪个工作区 (workspaceId)；',
    '2. 应该复用已有 Session (reuse)、新建 Session (new)，还是存在明显歧义需要确认 (clarify)。',
    '',
    '严格路由准则：',
    '- 只有当需求明显属于某个已有 Session 的延续（同一功能/Bug/重构/追问）时才选 reuse；如果是在同一项目开启全新独立主题，请选 new。',
    '- 对于 status 为 "done" 或长期未活跃的旧 Session，不要选择 reuse；若需求明确属于该工作区，请直接选 new。',
    '- 不要把跨项目或完全不相关的话题强行塞进旧 Session。',
    '- 当多个工作区或 Session 同样合理、且缺乏足够区分信号时，务必如实将 ambiguity 设为 "high" 并填写 runnerUp，宁可触发 clarify 也不要盲猜。',
    '- 只能返回输入列表中真实存在的 workspaceId 和 sessionId，绝不编造 ID。',
    '',
    'matchStrength 标尺（必须严格遵守）：',
    '- "exact": 明确提到项目名/唯一文件路径/明确指代唯一活跃任务',
    '- "strong": 结合项目技术栈、模块关键词、近期 Git 变更或 Session 状态卡高度匹配，无明显竞争项',
    '- "moderate": 有一定线索匹配，但存在一定不确定性或次优候选',
    '- "weak": 线索很弱、非常泛化，难以确认归属',
    '',
    '你必须且只能输出一个合法 JSON 对象，禁止任何多余解释文本，字段格式如下：',
    '{',
    '  "workspaceId": "工作区id 或 null",',
    '  "action": "reuse | new | clarify",',
    '  "sessionId": "复用的session短id（仅action=reuse时填写，否则null）",',
    '  "matchStrength": "exact | strong | moderate | weak",',
    '  "ambiguity": "none | minor | high",',
    '  "evidence": ["命中的关键证据，如 matching_module / recent_git / same_topic"],',
    '  "reason": "一句简明中文理由（<=40字）",',
    '  "suggestedTitle": "新建会话时的简短中文标题（<=16字）",',
    '  "runnerUp": {',
    '    "workspaceId": "第二可能的工作区id或null",',
    '    "sessionId": "第二可能的session短id或null",',
    '    "matchStrength": "exact | strong | moderate | weak",',
    '    "reason": "简短说明为什么它也是候选"',
    '  } // 若完全无竞争候选则填 null',
    '}',
  ].join('\n');
}

export function buildRoutingUserPrompt(input: RoutingPromptInput): string {
  const now = input.now ?? new Date();

  const workspaceBlocks = input.workspaces.map((ws) => ({
    id: ws.id,
    aliases: ws.aliases,
    desc: ws.description,
    stack: ws.techStack,
    branch: ws.gitBranch,
    recentCommits: ws.recentCommits.slice(0, 3),
    recentPaths: ws.recentPaths.slice(0, 6),
  }));

  const sessionBlocks = input.sessions.map((s) => ({
    id: s.id,
    workspaceId: s.workspaceId,
    title: s.title,
    summary: s.summary,
    modules: s.touchedModules.slice(0, 8),
    status: s.status,
    turns: s.turnCount,
    active: formatAge(s.lastActiveAt, now),
  }));

  const constraints: string[] = [];
  if (input.hintWorkspaceId) {
    constraints.push(`用户已明确锁定工作区: ${input.hintWorkspaceId}`);
  }
  if (input.forceNew) {
    constraints.push('用户已明确要求新建会话 (action 必须为 new)');
  }

  return [
    `当前时间: ${now.toISOString()}`,
    constraints.length > 0 ? `硬约束:\n- ${constraints.join('\n- ')}` : '',
    `工作区列表 (${workspaceBlocks.length}):\n${JSON.stringify(workspaceBlocks, null, 2)}`,
    `活跃 Session 状态卡 (${sessionBlocks.length}):\n${JSON.stringify(sessionBlocks, null, 2)}`,
    `用户需求:\n${input.userPrompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildCardUpdateSystemPrompt(): string {
  return [
    '你是会话状态卡维护助手。请根据本轮对话将 Session 状态压缩为紧凑 JSON，供后续路由精准匹配。',
    '只输出合法 JSON 对象：',
    '{',
    '  "title": "简短中文标题（<=16字）",',
    '  "summary": "当前任务目标、已完成内容和下一步（<=120字）",',
    '  "status": "active | waiting | done",',
    '  "touchedModules": ["涉及的关键文件路径或模块名，最多8个"]',
    '}',
  ].join('\n');
}

export function buildCardUpdateUserPrompt(params: {
  previousTitle: string;
  previousSummary: string;
  previousModules: string[];
  userPrompt: string;
  assistantReply: string;
  observedFiles: string[];
}): string {
  return [
    `旧标题: ${params.previousTitle}`,
    `旧摘要: ${params.previousSummary || '(无)'}`,
    `历史模块: ${JSON.stringify(params.previousModules)}`,
    `本轮工具触达文件: ${JSON.stringify(params.observedFiles)}`,
    `本轮用户需求: ${params.userPrompt.slice(0, 600)}`,
    `本轮助手回复摘要: ${params.assistantReply.slice(0, 1200)}`,
  ].join('\n');
}
