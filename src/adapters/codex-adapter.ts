import { execFileSync, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import { JsonlFramer } from './jsonl-framer.js';
import { collectNonJsonLine, formatInvalidStreamError } from './stream-diagnostics.js';
import type {
  AgentAdapter,
  AgentAttachOptions,
  AgentAttachSpec,
  AgentRunRequest,
  AgentRunResult,
  AgentStreamCallbacks,
} from './types.js';

type CodexConfig = AppConfig['agent']['codex'];

interface CodexEventBase {
  type?: string;
  thread_id?: string;
  message?: string;
  error?: { message?: string };
  item?: {
    id?: string;
    type?: string;
    text?: string;
    command?: string;
    exit_code?: number;
    status?: string;
    changes?: Array<{ path?: string }>;
  };
}

export function buildCodexRunArgs(cfg: CodexConfig, req: AgentRunRequest): string[] {
  const args: string[] =
    req.isNewSession === false && req.externalSessionId
      ? ['exec', 'resume', req.externalSessionId, '--json']
      : ['exec', '--json'];

  if (cfg.model) {
    args.push('--model', cfg.model);
  }
  if (cfg.sandbox) {
    args.push('--sandbox', cfg.sandbox);
  }
  if (cfg.extraArgs.length > 0) {
    args.push(...cfg.extraArgs);
  }

  args.push('--', req.prompt);
  return args;
}

export function buildCodexAttachArgs(
  cfg: CodexConfig,
  externalSessionId: string,
  options?: AgentAttachOptions,
): string[] {
  const args: string[] = [];
  if (!options?.isNewSession && externalSessionId) {
    args.push('resume', externalSessionId);
  }
  if (cfg.model) {
    args.push('--model', cfg.model);
  }
  return args;
}

export class CodexStreamAccumulator {
  sessionId: string;
  private replyParts: string[] = [];
  private readonly files = new Set<string>();
  private readonly startedAt = new Map<string, number>();
  stopReason = 'stop';
  errorMessage = '';

  constructor(initialSessionId: string) {
    this.sessionId = initialSessionId;
  }

  consumeEvent(event: CodexEventBase, callbacks?: AgentStreamCallbacks): void {
    switch (event.type) {
      case 'thread.started': {
        if (typeof event.thread_id === 'string' && event.thread_id) {
          this.sessionId = event.thread_id;
          callbacks?.onSessionHeader?.(event.thread_id);
        }
        break;
      }

      case 'item.started': {
        const item = event.item;
        if (!item) break;
        const itemId = item.id ?? `${item.type ?? 'tool'}-${this.startedAt.size}`;
        if (item.type === 'command_execution') {
          this.startedAt.set(itemId, Date.now());
          const cmd = (item.command ?? 'shell').trim();
          callbacks?.onToolStart?.('bash', cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd);
        } else if (item.type === 'file_change') {
          this.startedAt.set(itemId, Date.now());
          callbacks?.onToolStart?.('edit', 'file_change');
        }
        break;
      }

      case 'item.completed': {
        const item = event.item;
        if (!item) break;
        const started = item.id ? this.startedAt.get(item.id) : undefined;
        const durationMs = started !== undefined ? Date.now() - started : undefined;
        if (item.id) this.startedAt.delete(item.id);

        if (item.type === 'agent_message' && typeof item.text === 'string' && item.text) {
          this.replyParts.push(item.text);
          callbacks?.onTextDelta?.(item.text);
        } else if (item.type === 'command_execution') {
          const isError =
            typeof item.exit_code === 'number' ? item.exit_code !== 0 : item.status === 'failed';
          callbacks?.onToolEnd?.('bash', isError, durationMs);
        } else if (item.type === 'file_change') {
          if (Array.isArray(item.changes)) {
            for (const ch of item.changes) {
              if (typeof ch.path === 'string' && ch.path.trim()) {
                this.files.add(ch.path.trim());
              }
            }
          }
          callbacks?.onToolEnd?.('edit', item.status === 'failed', durationMs);
        }
        break;
      }

      case 'turn.failed':
      case 'error': {
        this.stopReason = 'error';
        this.errorMessage = event.error?.message || event.message || 'Codex 返回执行错误';
        break;
      }

      default:
        break;
    }
  }

  toResult(): AgentRunResult {
    return {
      externalSessionId: this.sessionId,
      assistantReply: this.replyParts.join('\n\n'),
      observedFiles: Array.from(this.files),
      aborted: false,
      stopReason: this.stopReason,
    };
  }
}

export class CodexAdapter implements AgentAdapter {
  readonly name = 'codex' as const;
  readonly displayName = 'Codex CLI';

  constructor(private readonly cfg: CodexConfig) {}

  buildAttachSpec(
    cwd: string,
    externalSessionId: string,
    options?: AgentAttachOptions,
  ): AgentAttachSpec {
    return {
      binary: this.cfg.binary,
      args: buildCodexAttachArgs(this.cfg, externalSessionId, options),
      cwd,
    };
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const args = buildCodexRunArgs(this.cfg, request);
    const framer = new JsonlFramer();
    const acc = new CodexStreamAccumulator(request.externalSessionId);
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
              acc.consumeEvent(event as CodexEventBase, callbacks);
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
        reject(new Error(`启动 Codex CLI 失败 (${this.cfg.binary}): ${err.message}`));
      });
      child.on('close', (code) => {
        handleLines(framer.flush());
        if (code !== 0) {
          reject(
            new Error(
              `Codex 执行失败 (exit ${code ?? -1}): ${stderr.trim() || acc.errorMessage || nonJsonLines.join(' | ') || '未知错误'}`,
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
          agentLabel: 'Codex CLI',
          loginHint: '请在终端运行 `codex` 完成登录认证，或配置 OPENAI_API_KEY 环境变量。',
          nonJsonLines,
          stderr,
        }),
      );
    }

    const result = acc.toResult();
    if (exitCode !== 0 || result.stopReason === 'error') {
      throw new Error(
        `Codex 会话未正常完成: ${acc.errorMessage || stderr.trim() || nonJsonLines.join(' | ') || '请检查 codex 登录状态或沙箱配置'}`,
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
      child.on('error', (err) => reject(new Error(`无法启动 Codex 交互界面: ${err.message}`)));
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
      return { ok: true, detail: version || 'codex ok' };
    } catch (err) {
      return {
        ok: false,
        detail: `无法执行 ${this.cfg.binary}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
