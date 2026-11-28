import { execFileSync, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import type {
  AgentAdapter,
  AgentAttachSpec,
  AgentRunRequest,
  AgentRunResult,
  AgentStreamCallbacks,
} from './types.js';

type CustomAgentConfig = AppConfig['agent']['custom'];

export interface TemplateVars {
  prompt: string;
  sessionId: string;
  cwd: string;
  title: string;
}

/**
 * 逐个替换参数数组元素中的占位符，绝不拼接 shell 字符串，避免命令注入。
 */
export function interpolateTemplateArgs(templates: string[], vars: TemplateVars): string[] {
  return templates.map((item) =>
    item
      .replace(/\{\{prompt\}\}/g, vars.prompt)
      .replace(/\{\{sessionId\}\}/g, vars.sessionId)
      .replace(/\{\{cwd\}\}/g, vars.cwd)
      .replace(/\{\{title\}\}/g, vars.title),
  );
}

export class CustomAgentAdapter implements AgentAdapter {
  readonly name = 'custom' as const;
  readonly displayName = 'Custom CLI';

  constructor(private readonly cfg: CustomAgentConfig) {}

  buildAttachSpec(cwd: string, externalSessionId: string): AgentAttachSpec {
    if (!this.cfg.binary.trim()) {
      throw new Error('未配置自定义 Agent 可执行命令 (agent.custom.binary)');
    }
    return {
      binary: this.cfg.binary.trim(),
      args: interpolateTemplateArgs(this.cfg.attachArgs, {
        prompt: '',
        sessionId: externalSessionId,
        cwd,
        title: '',
      }),
      cwd,
    };
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const binary = this.cfg.binary.trim();
    if (!binary) {
      throw new Error('未配置自定义 Agent 可执行命令 (agent.custom.binary)');
    }

    const args = interpolateTemplateArgs(this.cfg.runArgs, {
      prompt: request.prompt,
      sessionId: request.externalSessionId,
      cwd: request.cwd,
      title: request.title ?? '',
    });

    let stdout = '';
    let stderr = '';

    await new Promise<void>((resolve, reject) => {
      const child = spawn(binary, args, {
        cwd: request.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        stdout += text;
        callbacks?.onTextDelta?.(text);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('error', (err) => {
        reject(new Error(`启动自定义 Agent 失败 (${binary}): ${err.message}`));
      });
      child.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`自定义 Agent 执行失败 (exit ${code ?? -1}): ${stderr.trim() || '未知错误'}`));
          return;
        }
        resolve();
      });
    });

    return {
      externalSessionId: request.externalSessionId,
      assistantReply: stdout.trim(),
      observedFiles: [],
      aborted: false,
      stopReason: 'stop',
    };
  }

  async attach(cwd: string, externalSessionId: string): Promise<number> {
    const spec = this.buildAttachSpec(cwd, externalSessionId);
    return new Promise<number>((resolve, reject) => {
      const child = spawn(spec.binary, spec.args, { cwd: spec.cwd, stdio: 'inherit' });
      child.on('error', (err) => reject(new Error(`无法启动自定义 Agent 交互界面: ${err.message}`)));
      child.on('close', (code) => resolve(code ?? 0));
    });
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    const binary = this.cfg.binary.trim();
    if (!binary) {
      return { ok: false, detail: '未配置自定义 Agent 可执行命令' };
    }
    try {
      const output = execFileSync(binary, ['--version'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 4000,
      }).trim();
      return { ok: true, detail: output || `${binary} ok` };
    } catch (err) {
      return {
        ok: false,
        detail: `无法执行 ${binary}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
