import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PiCommandInfo, PiModelInfo } from 'pi-router-agent/core';
import { afterEach, describe, expect, it } from 'vitest';
import { PiAutocompleteBridge } from '../electron/pi-autocomplete-bridge.js';

const SAMPLE_COMMANDS: PiCommandInfo[] = [
  {
    name: 'skill:grill-me',
    command: '/skill:grill-me',
    source: 'skill',
    description: '对方案做压力测试和深度追问',
    scope: 'user',
  },
  {
    name: 'skill:find-skills',
    command: '/skill:find-skills',
    source: 'skill',
    description: '发现并安装 agent skills',
    scope: 'user',
  },
  {
    name: 'model',
    command: '/model',
    source: 'builtin',
    description: '切换当前会话模型',
  },
  {
    name: 'thinking',
    command: '/thinking',
    source: 'builtin',
    description: '切换思考强度',
  },
  {
    name: 'compact',
    command: '/compact',
    source: 'builtin',
    description: '压缩上下文',
  },
];

const SAMPLE_MODELS: PiModelInfo[] = [
  {
    provider: 'cpr',
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    reasoning: true,
    contextWindow: 128000,
    maxTokens: 16384,
  },
  {
    provider: 'anthropic',
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    reasoning: true,
    contextWindow: 200000,
    maxTokens: 8192,
  },
];

describe('PiAutocompleteBridge', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createWorkspaceFixture(): string {
    const dir = mkdtempSync(join(tmpdir(), 'ra-pi-ac-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'src', 'utils'), { recursive: true });
    writeFileSync(join(dir, 'README.md'), '# Demo\n');
    writeFileSync(join(dir, 'src', 'app.ts'), 'export const app = 1;\n');
    writeFileSync(join(dir, 'src', 'utils', 'helper.ts'), 'export const help = () => {};\n');
    return dir;
  }

  it('loads native Pi CombinedAutocompleteProvider and resolves slash & skill commands', async () => {
    const cwd = createWorkspaceFixture();
    const bridge = new PiAutocompleteBridge('pi');
    const ready = await bridge.isNativeReady();
    expect(ready).toBe(true);

    const res = await bridge.getSuggestions({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['/grill'],
      cursorLine: 0,
      cursorCol: 6,
    });

    expect(res).not.toBeNull();
    expect(res?.source).toBe('pi-native');
    expect(res?.prefix).toBe('/grill');
    expect(res?.items.some((item) => item.value === 'skill:grill-me')).toBe(true);

    const grillItem = res!.items.find((item) => item.value === 'skill:grill-me')!;
    const applied = await bridge.applyCompletion({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['/grill'],
      cursorLine: 0,
      cursorCol: 6,
      item: grillItem,
      prefix: res!.prefix,
    });

    expect(applied.lines).toEqual(['/skill:grill-me ']);
    expect(applied.cursorLine).toBe(0);
    expect(applied.cursorCol).toBe('/skill:grill-me '.length);
  });

  it('completes /model and /thinking arguments from session models and levels', async () => {
    const cwd = createWorkspaceFixture();
    const bridge = new PiAutocompleteBridge('pi');

    const modelRes = await bridge.getSuggestions({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['/model gpt'],
      cursorLine: 0,
      cursorCol: 10,
    });

    expect(modelRes?.source).toBe('pi-native');
    expect(modelRes?.items.some((item) => item.value.includes('gpt-6.2-sol'))).toBe(true);

    const thinkingRes = await bridge.getSuggestions({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['/thinking hi'],
      cursorLine: 0,
      cursorCol: 12,
    });

    expect(thinkingRes?.source).toBe('pi-native');
    expect(thinkingRes?.items.some((item) => item.value === 'high')).toBe(true);

    const highItem = thinkingRes!.items.find((item) => item.value === 'high')!;
    const appliedThinking = await bridge.applyCompletion({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['/thinking hi'],
      cursorLine: 0,
      cursorCol: 12,
      item: highItem,
      prefix: thinkingRes!.prefix,
    });

    expect(appliedThinking.lines).toEqual(['/thinking high']);
  });

  it('completes @ file references in the target workspace via Pi provider', async () => {
    const cwd = createWorkspaceFixture();
    const bridge = new PiAutocompleteBridge('pi');

    const atRes = await bridge.getSuggestions({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['请阅读 @READ'],
      cursorLine: 0,
      cursorCol: 9,
    });

    expect(atRes).not.toBeNull();
    expect(atRes?.source).toBe('pi-native');
    expect(atRes?.prefix).toBe('@READ');
    expect(atRes?.items.some((item) => item.value === '@README.md' && item.label === 'README.md')).toBe(true);

    const readmeItem = atRes!.items.find(
      (item) => item.value === '@README.md' && item.label === 'README.md',
    )!;
    const applied = await bridge.applyCompletion({
      cwd,
      commands: SAMPLE_COMMANDS,
      availableModels: SAMPLE_MODELS,
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
      lines: ['请阅读 @READ'],
      cursorLine: 0,
      cursorCol: 9,
      item: readmeItem,
      prefix: atRes!.prefix,
    });

    expect(applied.lines).toEqual(['请阅读 @README.md ']);
    expect(applied.cursorLine).toBe(0);
    expect(applied.cursorCol).toBe('请阅读 @README.md '.length);
  });
});
