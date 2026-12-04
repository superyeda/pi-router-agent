import { execFileSync, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import { JsonlFramer } from './jsonl-framer.js';
import {
  collectNonJsonLine,
  extractErrorMessage,
  formatInvalidStreamError,
} from './stream-diagnostics.js';
import type {
  AgentAdapter,
  AgentAttachOptions,
  AgentAttachSpec,
  AgentRunRequest,
  AgentRunResult,
  AgentStreamCallbacks,
} from './types.js';

type ClaudeConfig = AppConfig['agent']['claudeCode'];

interface ClaudeEventBase {
  type?: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  result?: unknown;
  error?: unknown;
  event?: {
    type?: string;
    delta?: { type?: string; text?: string };
  };
  message?: {
    role?: string;
    content?: unknown;
  };
  [key: string]: unknown;
}

export function buildClaudeRunArgs(cfg: ClaudeConfig, req: AgentRunRequest): string[] {
  const args: string[] = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
  ];

  if (req.isNewSession === false) {
    args.push('--resume', req.externalSessionId);
  } else {
    args.push('--session-id', req.externalSessionId);
    if (req.title) {
      args.push('--name', req.title);
    }
  }

  if (cfg.model) {
    args.push('--model', cfg.model);
  }
  if (cfg.permissionMode) {
    args.push('--permission-mode', cfg.permissionMode);
  }
  if (cfg.extraArgs.length > 0) {
    args.push(...cfg.extraArgs);
  }

  args.push('--', req.prompt);
  return args;
}

export function buildClaudeAttachArgs(
  cfg: ClaudeConfig,
  externalSessionId: string,
  options?: AgentAttachOptions,
): string[] {
  const args: string[] = options?.isNewSession
    ? ['--session-id', externalSessionId]
    : ['--resume', externalSessionId];
  if (cfg.model) {
    args.push('--model', cfg.model);
  }
  if (cfg.permissionMode) {
    args.push('--permission-mode', cfg.permissionMode);
  }
  return args;
}

function extractFilePath(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'filePath', 'target', 'notebook_path']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return obj[key].trim();
    }
  }
  return null;
}

function summarizeClaudeTool(name: string, input: unknown): string {
  const filePath = extractFilePath(input);
  if (filePath) return filePath;
  if (input && typeof input === 'object' && 'command' in input) {
    const cmd = String((input as { command?: unknown }).command ?? '').trim();
    return cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd;
  }
  if (input && typeof input === 'object' && 'pattern' in input) {
    return String((input as { pattern?: unknown }).pattern ?? name).trim() || name;
  }
  return name;
}

export class ClaudeStreamAccumulator {
  sessionId: string;
  private streamedText = '';
  private authoritativeReply = '';
  private readonly files = new Set<string>();
  private readonly pendingTools = new Map<string, { name: string; startedAt: number }>();
  stopReason = 'stop';
  errorMessage = '';

  constructor(initialSessionId: string) {
    this.sessionId = initialSessionId;
  }

  consumeEvent(event: ClaudeEventBase, callbacks?: AgentStreamCallbacks): void {
    if (typeof event.session_id === 'string' && event.session_id && event.session_id !== this.sessionId) {
      this.sessionId = event.session_id;
      callbacks?.onSessionHeader?.(event.session_id);
    }

    switch (event.type) {
      case 'stream_event': {
        const delta = event.event?.delta;
        if (event.event?.type === 'content_block_delta' && delta?.type === 'text_delta' && typeof delta.text === 'string') {
          this.streamedText += delta.text;
          callbacks?.onTextDelta?.(delta.text);
        }
        break;
      }

      case 'assistant': {
        const content = event.message?.content;
        if (!Array.isArray(content)) break;
        const textParts: string[] = [];
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string') {
            textParts.push(b.text);
          } else if (b.type === 'tool_use') {
            const toolId = typeof b.id === 'string' ? b.id : `tool-${this.pendingTools.size}`;
            const toolName = typeof b.name === 'string' ? b.name : 'tool';
            const filePath = extractFilePath(b.input);
            if (filePath) this.files.add(filePath);
            if (!this.pendingTools.has(toolId)) {
              this.pendingTools.set(toolId, { name: toolName, startedAt: Date.now() });
              callbacks?.onToolStart?.(toolName, summarizeClaudeTool(toolName, b.input));
            }
          }
        }
        if (textParts.length > 0) {
          const joined = textParts.join('\n');
          this.authoritativeReply = joined;
          if (!this.streamedText) {
            this.streamedText = joined;
            callbacks?.onTextDelta?.(joined);
          }
        }
        break;
      }

      case 'user': {
        const content = event.message?.content;
        if (!Array.isArray(content)) break;
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'tool_result') {
            const toolId = typeof b.tool_use_id === 'string' ? b.tool_use_id : '';
            const tracked = toolId ? this.pendingTools.get(toolId) : undefined;
            if (tracked) {
              this.pendingTools.delete(toolId);
              callbacks?.onToolEnd?.(
                tracked.name,
                Boolean(b.is_error),
                Date.now() - tracked.startedAt,
              );
            }
          }
        }
        break;
      }

      case 'result': {
        if (typeof event.result === 'string' && event.result.trim()) {
          this.authoritativeReply = event.result;
          if (!this.streamedText) {
            callbacks?.onTextDelta?.(event.result);
          }
        }
        if (event.is_error || event.subtype === 'error') {
          this.stopReason = 'error';
          this.errorMessage =
            typeof event.result === 'string' && event.result
              ? event.result
              : extractErrorMessage(event.error, 'Claude Code 返回执行错误');
        }
        break;
      }

      default:
        break;
    }
  }

  toResult(): AgentRunResult {
    return {
      externalSessionId: this.sessionId,
      assistantReply: this.authoritativeReply || this.streamedText,
      observedFiles: Array.from(this.files),
      aborted: false,
      stopReason: this.stopReason,
    };
  }
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly name = 'claude-code' as const;
  readonly displayName = 'Claude Code';

  constructor(private readonly cfg: ClaudeConfig) {}

  buildAttachSpec(
    cwd: string,
    externalSessionId: string,
    options?: AgentAttachOptions,
  ): AgentAttachSpec {
    return {
      binary: this.cfg.binary,
      args: buildClaudeAttachArgs(this.cfg, externalSessionId, options),
      cwd,
    };
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const args = buildClaudeRunArgs(this.cfg, request);
    const framer = new JsonlFramer();
    const acc = new ClaudeStreamAccumulator(request.externalSessionId);
    let sawJsonEvent = false;
    const nonJsonLines: string[] = [];
    let stderr = '';

    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(this.cfg.binary, args, {
        cwd: request.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const handleLines = (lines: string[]) => {
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as unknown;
            if (event && typeof event === 'object') {
              sawJsonEvent = true;
              acc.consumeEvent(event as ClaudeEventBase, callbacks);
            } else {
              collectNonJsonLine(nonJsonLines, line);
            }
          } catch {
            collectNonJsonLine(nonJsonLines, line);
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => handleLines(framer.push(chunk)));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('error', (err) => {
        reject(new Error(`启动 Claude Code CLI 失败 (${this.cfg.binary}): ${err.message}`));
      });
      child.on('close', (code) => {
        handleLines(framer.flush());
        if (code !== 0) {
          reject(
            new Error(
              `Claude Code 执行失败 (exit ${code ?? -1}): ${stderr.trim() || acc.errorMessage || nonJsonLines.join(' | ') || '未知错误'}`,
            ),
          );
          return;
        }
        resolve(code ?? 0);
      });
    });

    if (!sawJsonEvent) {
      throw new Error(
        formatInvalidStreamError({
          agentLabel: 'Claude Code',
          loginHint: '请在终端运行 `claude` 完成登录认证，或配置 ANTHROPIC_API_KEY 环境变量。',
          nonJsonLines,
          stderr,
        }),
      );
    }

    const result = acc.toResult();
    if (exitCode !== 0 || result.stopReason === 'error') {
      throw new Error(
        `Claude Code 会话未正常完成: ${acc.errorMessage || stderr.trim() || nonJsonLines.join(' | ') || '请检查 claude 登录状态或模型配置'}`,
      );
    }
    return result;
  }

  async attach(
    cwd: string,
    externalSessionId: string,
    options?: AgentAttachOptions,
  ): Promise<number> {
    const spec = this.buildAttachSpec(cwd, externalSessionId, options);
    return new Promise<number>((resolve, reject) => {
      const child = spawn(spec.binary, spec.args, { cwd: spec.cwd, stdio: 'inherit' });
      child.on('error', (err) => reject(new Error(`无法启动 Claude Code 交互界面: ${err.message}`)));
      child.on('close', (code) => resolve(code ?? 0));
    });
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      const version = execFileSync(this.cfg.binary, ['--version'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 4000,
      }).trim();
      return { ok: true, detail: version || 'claude ok' };
    } catch (err) {
      return {
        ok: false,
        detail: `无法执行 ${this.cfg.binary}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
