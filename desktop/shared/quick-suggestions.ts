import type { PiCommandInfo, SessionCard, WorkspaceProfile } from './ipc-types.js';

export type SuggestionCategory =
  | 'workspace'
  | 'session'
  | 'skill'
  | 'prompt'
  | 'extension'
  | 'builtin';

export interface Suggestion {
  token: string;
  label: string;
  detail: string;
  category?: SuggestionCategory;
}

export function getQuickQuery(text: string, caret: number) {
  const match = /(?:^|\s)([@#/])([^\s]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const start = caret - match[1]!.length - match[2]!.length;
  const end = caret + (text.slice(caret).match(/^\S*/)?.[0].length ?? 0);
  return { trigger: match[1]!, query: match[2]!.toLowerCase(), start, end };
}

export function extractExplicitWorkspaceId(
  text: string,
  workspaces: WorkspaceProfile[],
): string | null {
  const match = text.match(/(?:^|\s)@([^\s]+)/);
  if (!match?.[1]) return null;
  const token = match[1].toLowerCase();
  const found = workspaces.find(
    (ws) =>
      ws.id.toLowerCase() === token ||
      ws.name.toLowerCase() === token ||
      ws.aliases.some((alias) => alias.toLowerCase() === token),
  );
  return found?.id ?? null;
}

const SOURCE_ORDER: Record<PiCommandInfo['source'], number> = {
  skill: 0,
  prompt: 1,
  extension: 2,
  builtin: 3,
};

export function getQuickSuggestions(
  selection: NonNullable<ReturnType<typeof getQuickQuery>>,
  workspaces: WorkspaceProfile[],
  sessions: SessionCard[],
  preferredWorkspaceId?: string | null,
  piCommands: PiCommandInfo[] = [],
): Suggestion[] {
  const { trigger, query } = selection;
  const matches = (...values: Array<string | undefined>) =>
    values.some((value) => (value ?? '').toLowerCase().includes(query));

  if (trigger === '@') {
    return workspaces
      .filter((ws) => matches(ws.id, ws.name, ...ws.aliases))
      .slice(0, 6)
      .map((ws) => ({
        token: `@${ws.id}`,
        label: `@${ws.id}`,
        detail: ws.description || ws.path,
        category: 'workspace' as const,
      }));
  }

  if (trigger === '/') {
    return [...piCommands]
      .sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source])
      .filter((cmd) => matches(cmd.name, cmd.command, cmd.description))
      .slice(0, 8)
      .map((cmd) => ({
        token: cmd.command,
        label: cmd.command,
        detail: cmd.description,
        category: cmd.source,
      }));
  }

  const options: Suggestion[] = [];
  if (matches('new', '新建会话')) {
    const token = '#new';
    options.push({ token, label: token, detail: '强制开启全新会话', category: 'session' });
  }
  return options.concat(
    sessions
      .filter((s) => s.status !== 'archived')
      .sort((a, b) => {
        if (preferredWorkspaceId) {
          const aMatch = a.workspaceId === preferredWorkspaceId ? 1 : 0;
          const bMatch = b.workspaceId === preferredWorkspaceId ? 1 : 0;
          if (aMatch !== bMatch) return bMatch - aMatch;
        }
        return b.lastActiveAt.localeCompare(a.lastActiveAt);
      })
      .slice(0, 50)
      .filter((s) => matches(s.id, s.title, s.workspaceId))
      .slice(0, 6 - options.length)
      .map((s) => ({
        token: `#${s.id}`,
        label: `#${s.id} · ${s.workspaceId}`,
        detail: s.title,
        category: 'session' as const,
      })),
  );
}

export function insertQuickSuggestion(
  text: string,
  selection: NonNullable<ReturnType<typeof getQuickQuery>>,
  suggestion: Suggestion,
) {
  const prefix = text.slice(0, selection.start) + suggestion.token;
  const tail = text.slice(selection.end);
  return {
    text: `${prefix} ${tail.startsWith(' ') ? tail.slice(1) : tail}`,
    caret: prefix.length + 1,
  };
}
