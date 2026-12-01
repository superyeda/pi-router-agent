import { describe, expect, it } from 'vitest';
import type { PiCommandInfo, SessionCard, WorkspaceProfile } from '../shared/ipc-types.js';
import {
  extractExplicitWorkspaceId,
  getQuickQuery,
  getQuickSuggestions,
  insertQuickSuggestion,
} from '../shared/quick-suggestions.js';

const workspaces = [
  { id: 'team/demo', aliases: ['示例'], name: 'Demo App', description: 'Demo' },
  { id: 'other-app', aliases: [], name: 'Other App', description: 'Other' },
] as WorkspaceProfile[];
const sessions = [
  { id: 's01', workspaceId: 'team/demo', title: 'Health check', status: 'active', lastActiveAt: '2026-01-01' },
  { id: 's02', workspaceId: 'team/demo', title: 'Archived', status: 'archived', lastActiveAt: '2026-01-02' },
  { id: 's03', workspaceId: 'other-app', title: 'Latest other task', status: 'active', lastActiveAt: '2026-01-03' },
] as SessionCard[];
const piCommands: PiCommandInfo[] = [
  { name: 'skill:grill-me', command: '/skill:grill-me', description: 'Interview plan', source: 'skill' },
  { name: 'review', command: '/review', description: 'Review staged git diff', source: 'prompt' },
  { name: 'compact', command: '/compact', description: 'Compact context', source: 'builtin' },
];

function suggestions(text: string) {
  const preferred = extractExplicitWorkspaceId(text, workspaces);
  return getQuickSuggestions(
    getQuickQuery(text, text.length)!,
    workspaces,
    sessions,
    preferred,
    piCommands,
  ).map((x) => x.token);
}

describe('quick launch autocomplete', () => {
  it('matches workspace aliases and keeps nested workspace ids intact', () => {
    expect(suggestions('@示例')).toEqual(['@team/demo']);
    expect(getQuickQuery('hello@example.com', 17)).toBeNull();
  });

  it('uses / for Pi commands and # for sessions and #new', () => {
    expect(suggestions('/')).toEqual(['/skill:grill-me', '/review', '/compact']);
    expect(suggestions('/grill')).toEqual(['/skill:grill-me']);
    expect(suggestions('#')).toEqual(['#new', '#s03', '#s01']);
    expect(suggestions('#health')).toEqual(['#s01']);
    expect(suggestions('#archived')).toEqual([]);
  });

  it('prioritizes sessions from the explicitly mentioned @workspace when using #', () => {
    expect(suggestions('@team/demo #')).toEqual(['#new', '#s01', '#s03']);
  });

  it('replaces the whole token around the caret without overwriting the rest of the draft', () => {
    const text = '继续 #healt 后续改动';
    const query = getQuickQuery(text, '继续 #hea'.length)!;
    const option = getQuickSuggestions(query, workspaces, sessions, null, piCommands)[0]!;
    expect(insertQuickSuggestion(text, query, option)).toEqual({ text: '继续 #s01 后续改动', caret: 8 });
  });
});
