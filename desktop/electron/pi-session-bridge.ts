import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  mergePiCommands,
  parsePiSlashCommand,
  PiAdapter,
  type PiAgentMessage,
  type PiBashResult,
  type PiCommandInfo,
  type PiCompactionResult,
  type PiExtensionUiRequest,
  type PiExtensionUiResponse,
  type PiModelInfo,
  type PiRpcClient,
  type PiRpcEvent,
  type RouterRuntime,
  scanLocalPiCommands,
  type SessionCard,
} from 'pi-router-agent/core';
import type {
  DesktopEvent,
  PiApplyCompletionResult,
  PiAutocompleteItem,
  PiAutocompleteResult,
  PiLiveEvent,
  PiSendInputResult,
  PiSessionSnapshot,
  WorkspaceFileSuggestion,
} from '../shared/ipc-types.js';
import { PiAutocompleteBridge } from './pi-autocomplete-bridge.js';

const IGNORED_FILE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  'dist-mac',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
]);

function isSubsequenceMatch(query: string, target: string): boolean {
  let qi = 0;
  for (let ti = 0; ti < target.length && qi < query.length; ti += 1) {
    if (target[ti] === query[qi]) qi += 1;
  }
  return qi === query.length;
}

export function formatCompactionError(err: unknown): { skipped: boolean; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (/nothing to compact/i.test(raw)) {
    return { skipped: true, message: '当前会话内容较少，暂无需压缩上下文' };
  }
  if (/already compacted/i.test(raw)) {
    return { skipped: true, message: '当前会话刚刚已压缩，暂无需重复压缩' };
  }
  const cleaned = raw.replace(/^(?:Compaction failed|Error):\s*/i, '').trim();
  return { skipped: false, message: cleaned || '上下文压缩失败' };
}

interface WorkspaceFileCacheEntry {
  files: WorkspaceFileSuggestion[];
  scannedAt: number;
}

interface ConnectedPiEntry {
  sessionId: string;
  externalSessionId: string;
  workspaceId: string;
  cwd: string;
  client: PiRpcClient;
  unsubscribe: () => void;
  statusEntries: Record<string, string>;
  widgets: Record<string, { lines: string[]; placement: 'aboveEditor' | 'belowEditor' }>;
  queuedSteering: string[];
  queuedFollowUp: string[];
  commands: PiCommandInfo[];
  availableModels: PiModelInfo[];
  availableThinkingLevels: string[];
  pinned: boolean;
}

export class PiSessionBridge {
  private readonly entries = new Map<string, ConnectedPiEntry>();
  private readonly fileCache = new Map<string, WorkspaceFileCacheEntry>();
  private readonly autocompleteBridge: PiAutocompleteBridge;

  constructor(
    private readonly runtime: RouterRuntime,
    private readonly emitEvent: (event: DesktopEvent) => void,
    private readonly onSessionCardUpdated?: () => void,
  ) {
    this.autocompleteBridge = new PiAutocompleteBridge(runtime.config.pi.binary);
  }

  private getPiAdapter(): PiAdapter | null {
    const candidate = this.runtime.adapters?.get('pi') ?? this.runtime.adapter;
    return candidate instanceof PiAdapter ? candidate : null;
  }

  async getCommands(workspaceId?: string): Promise<PiCommandInfo[]> {
    const ws = workspaceId ? this.runtime.workspaceRepo.getById(workspaceId) : null;
    const piAdapter = this.getPiAdapter();
    if (piAdapter) {
      return piAdapter.getCommands(ws?.path);
    }
    return scanLocalPiCommands(ws?.path, { includeBuiltins: true });
  }

  async connect(sessionId: string): Promise<PiSessionSnapshot> {
    const session = this.requirePiSession(sessionId);
    const ws = this.runtime.workspaceRepo.getById(session.workspaceId);
    if (!ws) {
      throw new Error(`找不到关联工作区: ${session.workspaceId}`);
    }

    const piAdapter = this.getPiAdapter();
    if (!piAdapter) {
      throw new Error('当前运行环境未启用 PiAdapter');
    }

    const existing = this.entries.get(session.id);
    if (existing && existing.client.isAlive) {
      return this.buildSnapshot(existing);
    }
    if (existing) {
      this.cleanupEntry(session.id, existing);
    }

    const client = piAdapter.rpcPool.acquire({
      cwd: ws.path,
      externalSessionId: session.externalSessionId,
      title: session.title,
    });
    piAdapter.rpcPool.pin(session.externalSessionId);
    client.setUiHandlerActive(true);

    const entry: ConnectedPiEntry = {
      sessionId: session.id,
      externalSessionId: session.externalSessionId,
      workspaceId: ws.id,
      cwd: ws.path,
      client,
      unsubscribe: () => {},
      statusEntries: {},
      widgets: {},
      queuedSteering: [],
      queuedFollowUp: [],
      commands: [],
      availableModels: [],
      availableThinkingLevels: [],
      pinned: true,
    };

    entry.unsubscribe = client.subscribe((rawEvent) => {
      this.handleRpcEvent(entry, rawEvent);
    });

    this.entries.set(session.id, entry);
    return this.buildSnapshot(entry);
  }

  async refresh(sessionId: string): Promise<PiSessionSnapshot> {
    return this.connect(sessionId);
  }

  disconnect(sessionId: string): { ok: boolean } {
    const entry = this.entries.get(sessionId);
    if (!entry) return { ok: false };
    this.cleanupEntry(sessionId, entry);
    return { ok: true };
  }

  async releaseExternalSession(externalSessionId: string): Promise<void> {
    for (const [sid, entry] of this.entries.entries()) {
      if (entry.externalSessionId === externalSessionId) {
        this.cleanupEntry(sid, entry);
        this.emitPi(sid, { type: 'disconnected', reason: '已切换至外部终端接管' });
      }
    }
    const piAdapter = this.getPiAdapter();
    if (piAdapter) {
      await piAdapter.releaseSession(externalSessionId);
    }
  }

  async sendInput(req: {
    sessionId: string;
    input: string;
    mode?: 'prompt' | 'steer' | 'followUp';
  }): Promise<PiSendInputResult> {
    const trimmed = req.input.trim();
    if (!trimmed) {
      return { ok: false, message: '请输入内容' };
    }

    const entry = await this.ensureEntry(req.sessionId);
    const parsed = parsePiSlashCommand(trimmed);

    if (parsed.kind === 'tui_only') {
      return {
        ok: false,
        handledBy: 'tui_only',
        message: parsed.hint,
      };
    }

    if (parsed.kind !== 'prompt') {
      const message = await this.executeControlCommand(entry, parsed);
      return { ok: true, handledBy: 'control', message };
    }

    if (req.mode === 'steer') {
      const res = await entry.client.steer(parsed.message);
      return { ok: true, handledBy: 'steer', disposition: res.disposition };
    }

    if (req.mode === 'followUp') {
      const res = await entry.client.followUp(parsed.message);
      return { ok: true, handledBy: 'followUp', disposition: res.disposition };
    }

    const state = await entry.client.getState().catch(() => null);
    const res = await entry.client.prompt(
      parsed.message,
      state?.isStreaming ? { streamingBehavior: 'steer' } : undefined,
    );

    if (res?.disposition === 'handled') {
      await this.syncStateAndMessages(entry);
    }

    return {
      ok: true,
      handledBy: state?.isStreaming ? 'steer' : 'prompt',
      disposition: res?.disposition,
    };
  }

  async abort(sessionId: string): Promise<{ ok: boolean }> {
    const entry = await this.ensureEntry(sessionId);
    await entry.client.abort();
    return { ok: true };
  }

  async clearQueue(sessionId: string): Promise<{ steering: string[]; followUp: string[] }> {
    const entry = await this.ensureEntry(sessionId);
    const cleared = await entry.client.clearQueue();
    entry.queuedSteering = [];
    entry.queuedFollowUp = [];
    this.emitPi(sessionId, { type: 'queue_update', steering: [], followUp: [] });
    return cleared;
  }

  async setModel(sessionId: string, provider: string, modelId: string): Promise<PiModelInfo> {
    const entry = await this.ensureEntry(sessionId);
    const model = await entry.client.setModel(provider, modelId);
    const levels = await entry.client.getAvailableThinkingLevels().catch(() => undefined);
    const state = await entry.client.getState().catch(() => null);
    this.emitPi(sessionId, {
      type: 'state_changed',
      state: {
        model,
        ...(state ? { thinkingLevel: state.thinkingLevel } : {}),
        ...(levels ? {} : {}),
      },
    });
    const stats = await entry.client.getSessionStats().catch(() => null);
    if (stats) this.emitPi(sessionId, { type: 'stats_updated', stats });
    return model;
  }

  async setThinkingLevel(sessionId: string, level: string): Promise<{ ok: boolean }> {
    const entry = await this.ensureEntry(sessionId);
    await entry.client.setThinkingLevel(level);
    this.emitPi(sessionId, { type: 'state_changed', state: { thinkingLevel: level } });
    return { ok: true };
  }

  async compact(
    sessionId: string,
    customInstructions?: string,
  ): Promise<{ ok: boolean; summary?: string; skipped?: boolean; message?: string }> {
    const entry = await this.ensureEntry(sessionId);
    try {
      const res = await entry.client.compact(customInstructions);
      await this.syncStateAndMessages(entry);
      return { ok: true, summary: res.summary };
    } catch (err) {
      const formatted = formatCompactionError(err);
      return {
        ok: false,
        skipped: formatted.skipped,
        message: formatted.message,
      };
    }
  }

  listWorkspaceFiles(
    sessionId: string,
    query = '',
    limit = 15,
  ): WorkspaceFileSuggestion[] {
    const session = this.runtime.sessionRepo.getById(sessionId);
    if (!session) {
      throw new Error(`未找到 Session: ${sessionId}`);
    }
    const rawQuery = query.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/');

    // 支持 Pi 原生的 @~/... 和 @/... 任意路径实时浏览
    if (rawQuery === '~' || rawQuery.startsWith('~/') || rawQuery.startsWith('/')) {
      return this.listExplicitPathEntries(rawQuery, limit);
    }

    const ws = this.runtime.workspaceRepo.getById(session.workspaceId);
    if (!ws || !fs.existsSync(ws.path)) {
      return [];
    }

    const index = this.getOrBuildFileIndex(ws.path);
    const cleanedQuery = rawQuery.replace(/^\.\//, '').toLowerCase();

    if (!cleanedQuery) {
      // 无输入时优先展示顶层目录和文件
      const topLevel = index.filter((item) => !item.path.includes('/'));
      return (topLevel.length > 0 ? topLevel : index).slice(0, limit);
    }

    const prefixMatches: WorkspaceFileSuggestion[] = [];
    const substringMatches: WorkspaceFileSuggestion[] = [];
    const fuzzyMatches: WorkspaceFileSuggestion[] = [];

    for (const item of index) {
      const lowerPath = item.path.toLowerCase();
      if (lowerPath.startsWith(cleanedQuery)) {
        prefixMatches.push(item);
      } else if (lowerPath.includes(cleanedQuery)) {
        substringMatches.push(item);
      } else if (isSubsequenceMatch(cleanedQuery, lowerPath)) {
        fuzzyMatches.push(item);
      }
    }

    return [...prefixMatches, ...substringMatches, ...fuzzyMatches].slice(0, limit);
  }

  getSessionWorkspacePath(sessionId: string): string | undefined {
    const session = this.runtime.sessionRepo.getById(sessionId);
    if (!session) return undefined;
    const ws = this.runtime.workspaceRepo.getById(session.workspaceId);
    return ws && fs.existsSync(ws.path) ? ws.path : undefined;
  }

  formatPickedPaths(sessionId: string, absPaths: string[]): WorkspaceFileSuggestion[] {
    const wsPath = this.getSessionWorkspacePath(sessionId);
    const resolvedWs = wsPath ? path.resolve(wsPath) : null;

    return absPaths.map((absPath) => {
      const resolved = path.resolve(absPath);
      let isDirectory = false;
      try {
        isDirectory = fs.statSync(resolved).isDirectory();
      } catch {
        isDirectory = false;
      }

      if (resolvedWs) {
        const rel = path.relative(resolvedWs, resolved);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          return { path: rel.replace(/\\/g, '/'), isDirectory };
        }
      }

      const home = os.homedir();
      if (resolved === home) {
        return { path: '~', isDirectory };
      }
      if (resolved.startsWith(`${home}${path.sep}`)) {
        return { path: `~/${resolved.slice(home.length + 1).replace(/\\/g, '/')}`, isDirectory };
      }

      return { path: resolved.replace(/\\/g, '/'), isDirectory };
    });
  }

  private listExplicitPathEntries(rawQuery: string, limit: number): WorkspaceFileSuggestion[] {
    const home = os.homedir();
    const isHomePrefix = rawQuery === '~' || rawQuery.startsWith('~/');
    const normalized = rawQuery === '~' ? '~/' : rawQuery;
    const lastSlash = normalized.lastIndexOf('/');
    const displayDir = normalized.slice(0, lastSlash + 1); // 如 "~/" 或 "~/Desktop/" 或 "/"
    const namePrefix = normalized.slice(lastSlash + 1);
    const lowerPrefix = namePrefix.toLowerCase();

    const fsDir = isHomePrefix
      ? path.join(home, displayDir.slice(2))
      : displayDir || '/';

    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(fsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const showHidden = namePrefix.startsWith('.');
    const items: WorkspaceFileSuggestion[] = [];
    for (const entry of dirEntries) {
      if (entry.name === '.DS_Store') continue;
      if (!showHidden && entry.name.startsWith('.')) continue;

      const lowerName = entry.name.toLowerCase();
      if (lowerPrefix && !lowerName.includes(lowerPrefix) && !isSubsequenceMatch(lowerPrefix, lowerName)) {
        continue;
      }

      let isDirectory = entry.isDirectory();
      if (!isDirectory && entry.isSymbolicLink()) {
        try {
          isDirectory = fs.statSync(path.join(fsDir, entry.name)).isDirectory();
        } catch {
          isDirectory = false;
        }
      }

      items.push({
        path: `${displayDir}${entry.name}`,
        isDirectory,
      });
    }

    items.sort((a, b) => {
      if (lowerPrefix) {
        const aStarts = path.basename(a.path).toLowerCase().startsWith(lowerPrefix) ? 0 : 1;
        const bStarts = path.basename(b.path).toLowerCase().startsWith(lowerPrefix) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.path.localeCompare(b.path);
    });

    return items.slice(0, limit);
  }

  private getOrBuildFileIndex(rootDir: string): WorkspaceFileSuggestion[] {
    const cached = this.fileCache.get(rootDir);
    if (cached && Date.now() - cached.scannedAt < 10_000) {
      return cached.files;
    }

    const collected: WorkspaceFileSuggestion[] = [];
    const maxEntries = 4000;
    const maxDepth = 6;

    const walk = (dir: string, relBase: string, depth: number) => {
      if (collected.length >= maxEntries || depth > maxDepth) return;
      let dirEntries: fs.Dirent[];
      try {
        dirEntries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      dirEntries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      for (const entry of dirEntries) {
        if (collected.length >= maxEntries) break;
        if (entry.name === '.DS_Store') continue;
        if (entry.isDirectory() && IGNORED_FILE_DIRS.has(entry.name)) continue;

        const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
        const isDir = entry.isDirectory();
        collected.push({ path: relPath, isDirectory: isDir });
        if (isDir) {
          walk(path.join(dir, entry.name), relPath, depth + 1);
        }
      }
    };

    walk(rootDir, '', 0);
    this.fileCache.set(rootDir, { files: collected, scannedAt: Date.now() });
    return collected;
  }

  async runBash(
    sessionId: string,
    command: string,
    excludeFromContext = false,
  ): Promise<PiBashResult> {
    const entry = await this.ensureEntry(sessionId);
    const res = await entry.client.bash(command, excludeFromContext);
    await this.syncStateAndMessages(entry);
    return res;
  }

  async abortBash(sessionId: string): Promise<{ ok: boolean }> {
    const entry = await this.ensureEntry(sessionId);
    await entry.client.abortBash();
    return { ok: true };
  }

  async setSessionName(sessionId: string, name: string): Promise<{ ok: boolean }> {
    const entry = await this.ensureEntry(sessionId);
    await entry.client.setSessionName(name);
    this.runtime.sessionRepo.updateCard(sessionId, { title: name });
    this.emitPi(sessionId, { type: 'state_changed', state: { sessionName: name } });
    this.onSessionCardUpdated?.();
    return { ok: true };
  }

  async exportHtml(sessionId: string, outputPath?: string): Promise<{ path: string }> {
    const entry = await this.ensureEntry(sessionId);
    return entry.client.exportHtml(outputPath);
  }

  respondExtensionUi(sessionId: string, response: PiExtensionUiResponse): { ok: boolean } {
    const entry = this.entries.get(sessionId);
    if (!entry || !entry.client.isAlive) return { ok: false };
    entry.client.respondExtensionUi(response);
    this.emitPi(sessionId, { type: 'extension_ui_resolved', requestId: response.id });
    return { ok: true };
  }

  async getAutocompleteSuggestions(req: {
    sessionId: string;
    lines: string[];
    cursorLine: number;
    cursorCol: number;
    force?: boolean;
  }): Promise<PiAutocompleteResult | null> {
    const context = await this.resolveAutocompleteContext(req.sessionId);
    return this.autocompleteBridge.getSuggestions({
      ...context,
      lines: req.lines,
      cursorLine: req.cursorLine,
      cursorCol: req.cursorCol,
      force: req.force,
    });
  }

  async applyAutocompleteCompletion(req: {
    sessionId: string;
    lines: string[];
    cursorLine: number;
    cursorCol: number;
    item: PiAutocompleteItem;
    prefix: string;
  }): Promise<PiApplyCompletionResult> {
    const context = await this.resolveAutocompleteContext(req.sessionId);
    return this.autocompleteBridge.applyCompletion({
      ...context,
      lines: req.lines,
      cursorLine: req.cursorLine,
      cursorCol: req.cursorCol,
      item: req.item,
      prefix: req.prefix,
    });
  }

  private async resolveAutocompleteContext(sessionId: string): Promise<{
    cwd: string;
    commands: PiCommandInfo[];
    availableModels: PiModelInfo[];
    availableThinkingLevels: string[];
  }> {
    const entry = this.entries.get(sessionId);
    if (entry && entry.client.isAlive) {
      if (entry.commands.length === 0) {
        entry.commands = scanLocalPiCommands(entry.cwd, { includeBuiltins: false });
      }
      return {
        cwd: entry.cwd,
        commands: entry.commands,
        availableModels: entry.availableModels,
        availableThinkingLevels: entry.availableThinkingLevels,
      };
    }

    const session = this.runtime.sessionRepo.getById(sessionId);
    if (!session) {
      throw new Error(`未找到 Session: ${sessionId}`);
    }
    const ws = this.runtime.workspaceRepo.getById(session.workspaceId);
    const cwd = ws?.path || process.cwd();
    return {
      cwd,
      commands: scanLocalPiCommands(cwd, { includeBuiltins: false }),
      availableModels: [],
      availableThinkingLevels: ['off', 'low', 'medium', 'high'],
    };
  }

  dispose(): void {
    for (const [sid, entry] of this.entries.entries()) {
      this.cleanupEntry(sid, entry);
    }
  }

  private requirePiSession(sessionId: string): SessionCard {
    const session = this.runtime.sessionRepo.getById(sessionId);
    if (!session) {
      throw new Error(`未找到 Session: ${sessionId}`);
    }
    if (session.adapter !== 'pi') {
      throw new Error(`Session #${session.id} 使用 ${session.adapter}，不支持原生 Pi 控制台`);
    }
    return session;
  }

  private async ensureEntry(sessionId: string): Promise<ConnectedPiEntry> {
    const existing = this.entries.get(sessionId);
    if (existing && existing.client.isAlive) {
      return existing;
    }
    await this.connect(sessionId);
    const created = this.entries.get(sessionId);
    if (!created) {
      throw new Error(`无法连接 Pi 会话 #${sessionId}`);
    }
    return created;
  }

  private cleanupEntry(sessionId: string, entry: ConnectedPiEntry): void {
    entry.unsubscribe();
    entry.client.setUiHandlerActive(false);
    if (entry.pinned) {
      entry.pinned = false;
      this.getPiAdapter()?.rpcPool.unpin(entry.externalSessionId);
    }
    if (this.entries.get(sessionId) === entry) {
      this.entries.delete(sessionId);
    }
  }

  private async buildSnapshot(entry: ConnectedPiEntry): Promise<PiSessionSnapshot> {
    const [state, messages, rpcCommands, availableModels, availableThinkingLevels, stats] =
      await Promise.all([
        entry.client.getState(),
        entry.client.getMessages(),
        entry.client.getCommands().catch(() => []),
        entry.client.getAvailableModels().catch(() => []),
        entry.client.getAvailableThinkingLevels().catch(() => ['off']),
        entry.client.getSessionStats().catch(() => null),
      ]);

    const localCommands = scanLocalPiCommands(entry.cwd, { includeBuiltins: false });
    const commands = mergePiCommands(rpcCommands, localCommands, true);
    entry.commands = commands;
    entry.availableModels = availableModels;
    entry.availableThinkingLevels = availableThinkingLevels;

    return {
      sessionId: entry.sessionId,
      externalSessionId: entry.externalSessionId,
      workspaceId: entry.workspaceId,
      connected: entry.client.isAlive,
      state,
      stats,
      messages,
      commands,
      availableModels,
      availableThinkingLevels,
      pendingUiRequests: entry.client.getPendingDialogRequests(),
      queuedSteering: [...entry.queuedSteering],
      queuedFollowUp: [...entry.queuedFollowUp],
      statusEntries: { ...entry.statusEntries },
      widgets: { ...entry.widgets },
    };
  }

  private async syncStateAndMessages(entry: ConnectedPiEntry): Promise<void> {
    if (!entry.client.isAlive) return;
    const [state, messages, stats] = await Promise.all([
      entry.client.getState().catch(() => null),
      entry.client.getMessages().catch(() => null),
      entry.client.getSessionStats().catch(() => null),
    ]);

    if (state) {
      this.emitPi(entry.sessionId, { type: 'state_changed', state });
    }
    if (messages) {
      this.emitPi(entry.sessionId, { type: 'messages_sync', messages });
    }
    if (stats) {
      this.emitPi(entry.sessionId, { type: 'stats_updated', stats });
    }
  }

  private async executeControlCommand(
    entry: ConnectedPiEntry,
    parsed: Exclude<ReturnType<typeof parsePiSlashCommand>, { kind: 'prompt' | 'tui_only' }>,
  ): Promise<string> {
    switch (parsed.kind) {
      case 'compact': {
        const res = await this.compact(entry.sessionId, parsed.customInstructions);
        if (!res.ok) {
          return res.message || '上下文压缩跳过';
        }
        return `上下文压缩完成：${res.summary ? res.summary.slice(0, 120) : '已完成'}`;
      }
      case 'set_model': {
        let provider = parsed.provider;
        let modelId = parsed.modelId;
        if (!provider) {
          const models = await entry.client.getAvailableModels();
          const hit = models.find(
            (m) =>
              m.id.toLowerCase() === modelId.toLowerCase() ||
              `${m.provider}/${m.id}`.toLowerCase() === modelId.toLowerCase(),
          );
          if (!hit) {
            throw new Error(`未找到模型 "${modelId}"，请在模型选择器中选择或使用 provider/modelId`);
          }
          provider = hit.provider;
          modelId = hit.id;
        }
        const m = await this.setModel(entry.sessionId, provider, modelId);
        return `已切换模型为 ${m.provider}/${m.id}`;
      }
      case 'set_thinking_level': {
        await this.setThinkingLevel(entry.sessionId, parsed.level);
        return `思考深度已设为 ${parsed.level}`;
      }
      case 'set_session_name': {
        await this.setSessionName(entry.sessionId, parsed.name);
        return `会话名称已更新为「${parsed.name}」`;
      }
      case 'clone': {
        const res = await entry.client.clone();
        await this.syncStateAndMessages(entry);
        return res.cancelled ? '克隆操作已取消' : '已克隆当前分支';
      }
      case 'export_html': {
        const res = await this.exportHtml(entry.sessionId, parsed.outputPath);
        return `已导出 HTML：${res.path}`;
      }
      case 'get_session_stats': {
        const stats = await entry.client.getSessionStats();
        this.emitPi(entry.sessionId, { type: 'stats_updated', stats });
        const pct = stats.contextUsage?.percent;
        return `Tokens: ${stats.tokens.total} · 费用 $${stats.cost.toFixed(4)}${pct !== null && pct !== undefined ? ` · 上下文 ${pct}%` : ''}`;
      }
      case 'bash': {
        const res = await this.runBash(entry.sessionId, parsed.command, parsed.excludeFromContext);
        return `命令已执行 (exit=${res.exitCode})`;
      }
      case 'abort': {
        await this.abort(entry.sessionId);
        return '已发送中止信号';
      }
      case 'clear_queue': {
        const res = await this.clearQueue(entry.sessionId);
        return `已清空排队（steer ${res.steering.length} / follow-up ${res.followUp.length}）`;
      }
    }
  }

  private handleRpcEvent(entry: ConnectedPiEntry, event: PiRpcEvent): void {
    const sid = entry.sessionId;
    switch (event.type) {
      case 'agent_start':
        this.emitPi(sid, { type: 'agent_start' });
        this.emitPi(sid, { type: 'state_changed', state: { isStreaming: true } });
        break;

      case 'agent_settled': {
        const aborted = Boolean(event.aborted);
        this.emitPi(sid, { type: 'agent_settled', aborted });
        this.emitPi(sid, { type: 'state_changed', state: { isStreaming: false } });
        // 同步最新对话消息、上下文统计，并刷新本地 SessionCard 活跃时间
        void (async () => {
          await this.syncStateAndMessages(entry);
          try {
            const cur = this.runtime.sessionRepo.getById(sid);
            if (cur) {
              this.runtime.sessionRepo.updateCard(sid, {
                incrementTurn: true,
                lastActiveAt: new Date().toISOString(),
              });
              this.onSessionCardUpdated?.();
            }
          } catch {
            // ignore
          }
        })();
        break;
      }

      case 'message_start':
        if (event.message) {
          this.emitPi(sid, {
            type: 'message_start',
            message: event.message as PiAgentMessage,
          });
        }
        break;

      case 'message_update':
        if (event.assistantMessageEvent) {
          this.emitPi(sid, {
            type: 'message_update',
            assistantMessageEvent: event.assistantMessageEvent as Extract<
              PiLiveEvent,
              { type: 'message_update' }
            >['assistantMessageEvent'],
          });
        }
        break;

      case 'message_end':
        if (event.message) {
          this.emitPi(sid, {
            type: 'message_end',
            message: event.message as PiAgentMessage,
          });
        }
        break;

      case 'tool_execution_start':
        this.emitPi(sid, {
          type: 'tool_execution_start',
          toolCallId: typeof event.toolCallId === 'string' ? event.toolCallId : undefined,
          toolName: typeof event.toolName === 'string' ? event.toolName : 'tool',
          args: event.args,
        });
        break;

      case 'tool_execution_update':
        this.emitPi(sid, {
          type: 'tool_execution_update',
          toolCallId: typeof event.toolCallId === 'string' ? event.toolCallId : undefined,
          toolName: typeof event.toolName === 'string' ? event.toolName : 'tool',
          args: event.args,
          partialResult: event.partialResult,
        });
        break;

      case 'tool_execution_end':
        this.emitPi(sid, {
          type: 'tool_execution_end',
          toolCallId: typeof event.toolCallId === 'string' ? event.toolCallId : undefined,
          toolName: typeof event.toolName === 'string' ? event.toolName : 'tool',
          result: event.result,
          isError: Boolean(event.isError),
          durationMs: typeof event.durationMs === 'number' ? event.durationMs : undefined,
        });
        break;

      case 'bash_execution_update':
        this.emitPi(sid, {
          type: 'bash_execution_update',
          id: typeof event.id === 'string' ? event.id : undefined,
          delta: typeof event.delta === 'string' ? event.delta : '',
        });
        break;

      case 'compaction_start':
        this.emitPi(sid, {
          type: 'compaction_start',
          reason: typeof event.reason === 'string' ? event.reason : undefined,
        });
        this.emitPi(sid, { type: 'state_changed', state: { isCompacting: true } });
        break;

      case 'compaction_end':
        this.emitPi(sid, {
          type: 'compaction_end',
          result: event.result as PiCompactionResult | undefined,
          aborted: typeof event.aborted === 'boolean' ? event.aborted : undefined,
          errorMessage: typeof event.errorMessage === 'string' ? event.errorMessage : undefined,
        });
        this.emitPi(sid, { type: 'state_changed', state: { isCompacting: false } });
        void this.syncStateAndMessages(entry);
        break;

      case 'auto_retry_start':
        this.emitPi(sid, {
          type: 'auto_retry_start',
          attempt: Number(event.attempt ?? 1),
          maxAttempts: Number(event.maxAttempts ?? 3),
          delayMs: Number(event.delayMs ?? 1000),
          errorMessage: typeof event.errorMessage === 'string' ? event.errorMessage : undefined,
        });
        break;

      case 'auto_retry_end':
        this.emitPi(sid, {
          type: 'auto_retry_end',
          success: Boolean(event.success),
          attempt: Number(event.attempt ?? 1),
          finalError: typeof event.finalError === 'string' ? event.finalError : undefined,
        });
        break;

      case 'queue_update': {
        const steering = Array.isArray(event.steering) ? event.steering.map(String) : [];
        const followUp = Array.isArray(event.followUp) ? event.followUp.map(String) : [];
        entry.queuedSteering = steering;
        entry.queuedFollowUp = followUp;
        this.emitPi(sid, { type: 'queue_update', steering, followUp });
        break;
      }

      case 'session_info_changed': {
        const name = typeof event.name === 'string' ? event.name : undefined;
        this.emitPi(sid, { type: 'state_changed', state: { sessionName: name } });
        if (name) {
          try {
            this.runtime.sessionRepo.updateCard(sid, { title: name });
            this.onSessionCardUpdated?.();
          } catch {
            // ignore
          }
        }
        break;
      }

      case 'thinking_level_changed':
        if (typeof event.level === 'string') {
          this.emitPi(sid, { type: 'state_changed', state: { thinkingLevel: event.level } });
        }
        break;

      case 'extension_ui_request': {
        const req = event as unknown as PiExtensionUiRequest;
        if (req.method === 'setStatus' && req.statusKey) {
          if (req.statusText) entry.statusEntries[req.statusKey] = req.statusText;
          else delete entry.statusEntries[req.statusKey];
        } else if (req.method === 'setWidget' && req.widgetKey) {
          if (Array.isArray(req.widgetLines) && req.widgetLines.length > 0) {
            entry.widgets[req.widgetKey] = {
              lines: req.widgetLines,
              placement: req.widgetPlacement ?? 'aboveEditor',
            };
          } else {
            delete entry.widgets[req.widgetKey];
          }
        }
        this.emitPi(sid, { type: 'extension_ui_request', request: req });
        break;
      }

      case 'extension_error':
        this.emitPi(sid, {
          type: 'extension_error',
          extensionPath: typeof event.extensionPath === 'string' ? event.extensionPath : undefined,
          event: typeof event.event === 'string' ? event.event : undefined,
          error: typeof event.error === 'string' ? event.error : '扩展执行出错',
        });
        break;

      case 'rpc_closed':
        this.cleanupEntry(sid, entry);
        this.emitPi(sid, {
          type: 'disconnected',
          reason: typeof event.error === 'string' ? event.error : 'Pi RPC 连接已关闭',
        });
        break;
    }
  }

  private emitPi(sessionId: string, event: PiLiveEvent): void {
    this.emitEvent({ type: 'pi:event', payload: { sessionId, event } });
  }
}
