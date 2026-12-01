import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PI_BUILTIN_RPC_COMMANDS,
  type PiCommandInfo,
  type PiModelInfo,
} from 'pi-router-agent/core';
import type {
  PiApplyCompletionResult,
  PiAutocompleteItem,
  PiAutocompleteResult,
} from '../shared/ipc-types.js';

interface PiTuiAutocompleteProviderInstance {
  getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<{ items: PiAutocompleteItem[]; prefix: string } | null>;
  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: PiAutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number };
}

interface PiTuiSlashCommand {
  name: string;
  description?: string;
  argumentHint?: string;
  getArgumentCompletions?: (
    argumentPrefix: string,
  ) => PiAutocompleteItem[] | null | Promise<PiAutocompleteItem[] | null>;
}

interface PiTuiModule {
  CombinedAutocompleteProvider: new (
    commands: Array<PiTuiSlashCommand | PiAutocompleteItem> | undefined,
    basePath: string,
    fdPath?: string | null,
  ) => PiTuiAutocompleteProviderInstance;
  fuzzyFilter?: <T>(items: T[], query: string, getText: (item: T) => string) => T[];
}

// 与 Pi InteractiveMode BUILTIN_SLASH_COMMANDS 对齐的补充命令
const EXTRA_PI_BUILTIN_COMMANDS: Array<{
  name: string;
  description: string;
  argumentHint?: string;
}> = [
  { name: 'settings', description: '打开 Pi 交互设置面板（需内嵌终端）' },
  { name: 'tree', description: '浏览与切换 Pi 会话树分支（需内嵌终端）' },
  { name: 'fork', description: '从历史消息分叉出新会话（需内嵌终端）' },
  { name: 'login', description: '配置 Provider 登录凭据（需内嵌终端）', argumentHint: '<provider>' },
  { name: 'logout', description: '移除 Provider 登录凭据（需内嵌终端）' },
  { name: 'reload', description: '重载扩展、技能、模板与主题（需内嵌终端）' },
  { name: 'resume', description: '恢复其他 Pi 会话（需内嵌终端）' },
  { name: 'new', description: '开启新的 Pi 上下文（需内嵌终端）' },
  { name: 'hotkeys', description: '查看 Pi 终端快捷键（需内嵌终端）' },
  { name: 'changelog', description: '查看 Pi 更新日志（需内嵌终端）' },
  { name: 'trust', description: '保存当前项目信任决策（需内嵌终端）' },
  { name: 'share', description: '分享当前会话链接（需内嵌终端）' },
  { name: 'copy', description: '复制最后一条助手回复（需内嵌终端）' },
  { name: 'quit', description: '退出当前 Pi 会话（需内嵌终端）' },
];

function findFdBinary(piAgentDir: string): string | null {
  const managedFd = path.join(piAgentDir, 'bin', process.platform === 'win32' ? 'fd.exe' : 'fd');
  if (fs.existsSync(managedFd)) return managedFd;

  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['fd'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split(/\r?\n/)[0];
    return out || null;
  } catch {
    return null;
  }
}

function resolvePiTuiAutocompletePath(piBinary: string, piAgentDir: string): string | null {
  // 1. 优先查 ~/.pi/agent/install/current-version 托管安装路径
  const currentVerFile = path.join(piAgentDir, 'install', 'current-version');
  if (fs.existsSync(currentVerFile)) {
    try {
      const ver = fs.readFileSync(currentVerFile, 'utf-8').trim();
      const candidate = path.join(
        piAgentDir,
        'install',
        'releases',
        ver,
        'node_modules',
        '@earendil-works',
        'pi-tui',
        'dist',
        'autocomplete.js',
      );
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }

  // 2. 沿 pi 可执行文件 realpath 向上查找 node_modules/@earendil-works/pi-tui
  try {
    const binPath = path.isAbsolute(piBinary)
      ? piBinary
      : execFileSync(process.platform === 'win32' ? 'where' : 'which', [piBinary], {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .trim()
          .split(/\r?\n/)[0];
    if (binPath) {
      let cur = path.dirname(fs.realpathSync(binPath));
      for (let i = 0; i < 6; i += 1) {
        const candidate = path.join(
          cur,
          'node_modules',
          '@earendil-works',
          'pi-tui',
          'dist',
          'autocomplete.js',
        );
        if (fs.existsSync(candidate)) return candidate;
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    }
  } catch {
    // ignore
  }

  return null;
}

function simpleFuzzyFilter<T>(items: T[], query: string, getText: (item: T) => string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => {
    const text = getText(item).toLowerCase();
    if (text.includes(q)) return true;
    let qi = 0;
    for (let ti = 0; ti < text.length && qi < q.length; ti += 1) {
      if (text[ti] === q[qi]) qi += 1;
    }
    return qi === q.length;
  });
}

export interface PiAutocompleteParams {
  cwd: string;
  commands: PiCommandInfo[];
  availableModels: PiModelInfo[];
  availableThinkingLevels: string[];
  lines: string[];
  cursorLine: number;
  cursorCol: number;
  force?: boolean;
}

/**
 * 桥接本机 Pi 原生 `@earendil-works/pi-tui` 的 `CombinedAutocompleteProvider`：
 * 复用 Pi 官方的 `/` 指令、`/skill:*`、`/model` & `/thinking` 参数与 `@` / `fd` 文件路径模糊补全。
 */
export class PiAutocompleteBridge {
  private loadedPromise: Promise<PiTuiModule | null> | null = null;
  private readonly fdPath: string | null;
  private readonly piAgentDir: string;
  private readonly providerCache = new Map<
    string,
    { key: string; provider: PiTuiAutocompleteProviderInstance }
  >();

  constructor(private readonly piBinary = 'pi') {
    this.piAgentDir =
      process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
    this.fdPath = findFdBinary(this.piAgentDir);
  }

  async isNativeReady(): Promise<boolean> {
    const mod = await this.loadPiTui();
    return Boolean(mod);
  }

  private async loadPiTui(): Promise<PiTuiModule | null> {
    if (!this.loadedPromise) {
      this.loadedPromise = (async () => {
        const autoPath = resolvePiTuiAutocompletePath(this.piBinary, this.piAgentDir);
        if (!autoPath) return null;
        try {
          const autoMod = (await import(pathToFileURL(autoPath).href)) as {
            CombinedAutocompleteProvider?: PiTuiModule['CombinedAutocompleteProvider'];
          };
          if (!autoMod.CombinedAutocompleteProvider) return null;
          const fuzzyPath = path.join(path.dirname(autoPath), 'fuzzy.js');
          let fuzzyFilter: PiTuiModule['fuzzyFilter'];
          if (fs.existsSync(fuzzyPath)) {
            const fuzzyMod = (await import(pathToFileURL(fuzzyPath).href)) as {
              fuzzyFilter?: PiTuiModule['fuzzyFilter'];
            };
            fuzzyFilter = fuzzyMod.fuzzyFilter;
          }
          return {
            CombinedAutocompleteProvider: autoMod.CombinedAutocompleteProvider,
            fuzzyFilter,
          };
        } catch {
          return null;
        }
      })();
    }
    return this.loadedPromise;
  }

  private async getProvider(
    params: PiAutocompleteParams,
  ): Promise<{ provider: PiTuiAutocompleteProviderInstance; native: boolean } | null> {
    const mod = await this.loadPiTui();
    if (!mod) return null;

    const filterFn = mod.fuzzyFilter ?? simpleFuzzyFilter;
    const slashCommands = this.buildSlashCommands(params, filterFn);
    const cacheKey = [
      params.cwd,
      params.commands.map((c) => c.name).join(','),
      params.availableModels.map((m) => `${m.provider}/${m.id}`).join(','),
      params.availableThinkingLevels.join(','),
    ].join('|');

    const cached = this.providerCache.get(params.cwd);
    if (cached && cached.key === cacheKey) {
      return { provider: cached.provider, native: true };
    }

    const provider = new mod.CombinedAutocompleteProvider(
      slashCommands,
      params.cwd,
      this.fdPath,
    );
    this.providerCache.set(params.cwd, { key: cacheKey, provider });
    return { provider, native: true };
  }

  private buildSlashCommands(
    params: PiAutocompleteParams,
    filterFn: <T>(items: T[], query: string, getText: (item: T) => string) => T[],
  ): PiTuiSlashCommand[] {
    const seen = new Set<string>();
    const list: PiTuiSlashCommand[] = [];

    const addCmd = (cmd: PiTuiSlashCommand) => {
      const key = cmd.name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(cmd);
    };

    // 1. RPC 可执行内置命令 + TUI 内置命令
    for (const b of PI_BUILTIN_RPC_COMMANDS) {
      const cmd: PiTuiSlashCommand = {
        name: b.name,
        description: b.description,
        ...(b.argumentHint ? { argumentHint: b.argumentHint } : {}),
      };

      if (b.name === 'model') {
        cmd.getArgumentCompletions = (prefix: string) => {
          if (params.availableModels.length === 0) return null;
          const items = filterFn(
            params.availableModels,
            prefix,
            (m) => `${m.provider}/${m.id} ${m.name ?? ''}`,
          );
          return items.slice(0, 20).map((m) => ({
            value: `${m.provider}/${m.id}`,
            label: m.id,
            description: m.provider,
          }));
        };
      } else if (b.name === 'thinking') {
        cmd.getArgumentCompletions = (prefix: string) => {
          const levels =
            params.availableThinkingLevels.length > 0
              ? params.availableThinkingLevels
              : ['off', 'low', 'medium', 'high'];
          return filterFn(levels, prefix, (l) => l).map((l) => ({
            value: l,
            label: l,
          }));
        };
      }

      addCmd(cmd);
    }

    for (const extra of EXTRA_PI_BUILTIN_COMMANDS) {
      addCmd({
        name: extra.name,
        description: extra.description,
        ...(extra.argumentHint ? { argumentHint: extra.argumentHint } : {}),
      });
    }

    // 2. 来自 Pi 会话的 skills / prompt templates / extension commands
    for (const c of params.commands) {
      if (c.source === 'builtin') continue;
      addCmd({
        name: c.name,
        description: c.description,
        ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}),
      });
    }

    return list;
  }

  async getSuggestions(params: PiAutocompleteParams): Promise<PiAutocompleteResult | null> {
    const resolved = await this.getProvider(params);
    if (!resolved) {
      return this.fallbackSuggestions(params);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    timer.unref?.();
    try {
      const res = await resolved.provider.getSuggestions(
        params.lines,
        params.cursorLine,
        params.cursorCol,
        { signal: controller.signal, force: params.force },
      );
      if (!res || res.items.length === 0) return null;
      return {
        items: res.items,
        prefix: res.prefix,
        source: 'pi-native',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async applyCompletion(
    params: PiAutocompleteParams & { item: PiAutocompleteItem; prefix: string },
  ): Promise<PiApplyCompletionResult> {
    const resolved = await this.getProvider(params);
    if (resolved) {
      return resolved.provider.applyCompletion(
        params.lines,
        params.cursorLine,
        params.cursorCol,
        params.item,
        params.prefix,
      );
    }

    const currentLine = params.lines[params.cursorLine] ?? '';
    const before = currentLine.slice(0, Math.max(0, params.cursorCol - params.prefix.length));
    const after = currentLine.slice(params.cursorCol);
    const isSlash = params.prefix.startsWith('/') && before.trim() === '' && !params.prefix.slice(1).includes('/');
    const inserted = isSlash ? `/${params.item.value} ` : params.item.value;
    const nextLines = [...params.lines];
    nextLines[params.cursorLine] = `${before}${inserted}${after}`;
    return {
      lines: nextLines,
      cursorLine: params.cursorLine,
      cursorCol: before.length + inserted.length,
    };
  }

  private fallbackSuggestions(params: PiAutocompleteParams): PiAutocompleteResult | null {
    const line = (params.lines[params.cursorLine] ?? '').slice(0, params.cursorCol);
    const trimmed = line.trimStart();
    if (!trimmed.startsWith('/') || trimmed.includes(' ')) return null;
    const query = trimmed.slice(1);
    const all = this.buildSlashCommands(params, simpleFuzzyFilter);
    const matched = simpleFuzzyFilter(all, query, (c) => c.name).slice(0, 12);
    if (matched.length === 0) return null;
    return {
      items: matched.map((c) => ({
        value: c.name,
        label: c.name,
        ...(c.description ? { description: c.description } : {}),
      })),
      prefix: trimmed,
      source: 'fallback',
    };
  }
}
