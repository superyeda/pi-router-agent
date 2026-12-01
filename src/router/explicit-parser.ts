import type { SessionCard } from '../store/session-repo.js';
import type { WorkspaceProfile } from '../store/workspace-repo.js';

export interface ExplicitParseResult {
  cleanedPrompt: string;
  explicitWorkspace: WorkspaceProfile | null;
  explicitSession: SessionCard | null;
  forceNew: boolean;
  continueRecent: boolean;
  hasDeicticReference: boolean;
  mentionedWorkspaces: WorkspaceProfile[];
}

const FORCE_NEW_PATTERNS = [
  /(?:^|\s)(?:#new|\/new)(?:\s|$)/i,
  /(?:新开|另开|新建)(?:一个)?(?:会话|对话|session|任务)/i,
  /\b(?:start|open|create)\s+(?:a\s+)?new\s+session\b/i,
];

const CONTINUE_RECENT_PATTERNS = [
  /^(?:继续|接着)(?:刚才|刚刚|上个|上一个|上次)(?:那个|的)?(?:任务|会话|对话|改动|工作)?/i,
  /^(?:continue|resume)\s+(?:the\s+)?(?:last|previous|recent)\s*(?:session|task)?/i,
];

const DEICTIC_PATTERNS = [
  /刚才|刚刚|上一个|上个|上次|那个报错|那个问题|那个接口|再改一下|接着|顺便再|继续|补个单测|补一下单测/,
  /\b(?:that error|that bug|the previous|same issue|continue|follow up|also fix)\b/i,
];

function findWorkspaceByToken(
  token: string,
  workspaces: WorkspaceProfile[],
): WorkspaceProfile | null {
  const lower = token.trim().toLowerCase();
  return (
    workspaces.find(
      (ws) =>
        ws.id.toLowerCase() === lower ||
        ws.name.toLowerCase() === lower ||
        ws.aliases.some((a) => a.toLowerCase() === lower),
    ) ?? null
  );
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectMentionedWorkspaces(
  text: string,
  workspaces: WorkspaceProfile[],
): WorkspaceProfile[] {
  const lower = text.toLowerCase();
  const matched: WorkspaceProfile[] = [];

  for (const ws of workspaces) {
    const exactTargets = [ws.id, ws.name];
    const hitExact = exactTargets.some((target) => {
      if (target.length < 3) return false;
      const re = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(target.toLowerCase())}(?:$|[^a-z0-9_-])`);
      return re.test(lower);
    });
    if (hitExact) {
      matched.push(ws);
    }
  }
  return matched;
}

export function parseExplicitSignals(
  rawPrompt: string,
  workspaces: WorkspaceProfile[],
  sessions: SessionCard[],
): ExplicitParseResult {
  let working = rawPrompt.trim();
  let explicitWorkspace: WorkspaceProfile | null = null;
  let explicitSession: SessionCard | null = null;
  let forceNew = false;

  // 解析 @workspace
  const wsMatch = working.match(/(?:^|\s)@([a-zA-Z0-9._/-]+)/);
  if (wsMatch?.[1]) {
    const found = findWorkspaceByToken(wsMatch[1], workspaces);
    if (found) {
      explicitWorkspace = found;
      working = working.replace(wsMatch[0], ' ').trim();
    }
  }

  // 解析 #s01 指定 Session
  const sessMatch = working.match(/(?:^|\s)#(s\d+)\b/i);
  if (sessMatch?.[1]) {
    const token = sessMatch[1].toLowerCase();
    const found = sessions.find((s) => s.id.toLowerCase() === token);
    if (found) {
      explicitSession = found;
      working = working.replace(sessMatch[0], ' ').trim();
    }
  }

  // 解析 #new / 显式新建表述
  if (/(?:^|\s)(?:#new|\/new)(?:\s|$)/i.test(working)) {
    forceNew = true;
    working = working.replace(/(?:^|\s)(?:#new|\/new)(?=\s|$)/gi, ' ').trim();
  } else if (FORCE_NEW_PATTERNS.some((re) => re.test(working))) {
    forceNew = true;
  }

  // 若行内存在 /skill:<name>，将其提升到句首以确保 Pi CLI/RPC 能识别并展开该技能
  const inlineSkillMatch = /(?:^|\s)(\/skill:[a-z0-9][a-z0-9_-]*)(?=\s|$)/i.exec(working);
  if (inlineSkillMatch?.[1]) {
    const skillToken = inlineSkillMatch[1];
    const startsWithSkill = working.toLowerCase().startsWith(skillToken.toLowerCase());
    if (!startsWithSkill) {
      const rest = working.replace(inlineSkillMatch[0], ' ').replace(/\s{2,}/g, ' ').trim();
      working = rest ? `${skillToken} ${rest}` : skillToken;
    }
  }

  const continueRecent = CONTINUE_RECENT_PATTERNS.some((re) => re.test(working));
  const hasDeicticReference =
    continueRecent || DEICTIC_PATTERNS.some((re) => re.test(working));
  const mentionedWorkspaces = detectMentionedWorkspaces(working, workspaces);

  return {
    cleanedPrompt: working || rawPrompt.trim(),
    explicitWorkspace,
    explicitSession,
    forceNew,
    continueRecent,
    hasDeicticReference,
    mentionedWorkspaces,
  };
}
