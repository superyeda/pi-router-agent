import { spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';

export interface RouterLlmClient {
  readonly label: string;
  completeJson(systemPrompt: string, userPrompt: string): Promise<unknown>;
}

export function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error(`LLM 输出不是合法 JSON: ${trimmed.slice(0, 200)}`);
  }
}

class OpenAiCompatibleClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly timeoutMs: number,
  ) {
    this.label = `openai:${model}`;
  }

  async completeJson(systemPrompt: string, userPrompt: string): Promise<unknown> {
    const url = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`OpenAI-compatible API 错误 (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('OpenAI-compatible API 返回空内容');
    }
    return extractJsonObject(content);
  }
}

class GeminiRestClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly timeoutMs: number,
  ) {
    this.label = `gemini:${model}`;
  }

  async completeJson(systemPrompt: string, userPrompt: string): Promise<unknown> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Gemini API 错误 (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text) {
      throw new Error('Gemini API 返回空内容');
    }
    return extractJsonObject(text);
  }
}

class AnthropicRestClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly timeoutMs: number,
  ) {
    this.label = `anthropic:${model}`;
  }

  async completeJson(systemPrompt: string, userPrompt: string): Promise<unknown> {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 1024,
        temperature: 0,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Anthropic API 错误 (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = data.content?.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') ?? '';
    if (!text) {
      throw new Error('Anthropic API 返回空内容');
    }
    return extractJsonObject(text);
  }
}

export function buildPiStatelessArgs(options: {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  thinking?: string;
}): string[] {
  const args = [
    '--print',
    '--no-session',
    '--no-tools',
    '--no-extensions',
    '--no-mcp',
    '--no-skills',
    '--no-context-files',
    '--system-prompt',
    options.systemPrompt,
  ];
  if (options.model) {
    args.push('--model', options.model);
  }
  if (options.thinking) {
    args.push('--thinking', options.thinking);
  }
  args.push('--', options.userPrompt);
  return args;
}

class PiStatelessClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly binary: string,
    private readonly model: string | undefined,
    private readonly thinking: string | undefined,
    private readonly timeoutMs: number,
  ) {
    this.label = model ? `pi-cli:${model}` : 'pi-cli:default';
  }

  async completeJson(systemPrompt: string, userPrompt: string): Promise<unknown> {
    const args = buildPiStatelessArgs({
      systemPrompt,
      userPrompt,
      model: this.model,
      thinking: this.thinking,
    });
    const effectiveTimeoutMs = Math.max(this.timeoutMs, 45_000);

    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`pi 路由推理超时 (${effectiveTimeoutMs}ms)`));
      }, effectiveTimeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf-8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`启动 pi 失败: ${err.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`pi 路由推理失败 (exit ${code}): ${stderr.trim() || stdout.trim()}`));
          return;
        }
        resolve(stdout);
      });
    });

    return extractJsonObject(output);
  }
}

export function createRouterLlmClient(config: AppConfig): RouterLlmClient {
  const { provider, model, thinking, baseUrl, timeoutMs } = config.routerLlm;

  if (provider === 'openai') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.OPENAI_API_KEY;
    if (!key) throw new Error('未设置 OPENAI_API_KEY 或 ROUTER_LLM_API_KEY');
    return new OpenAiCompatibleClient(
      key,
      baseUrl || 'https://api.openai.com/v1',
      model || 'gpt-4o-mini',
      timeoutMs,
    );
  }

  if (provider === 'gemini') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.GEMINI_API_KEY;
    if (!key) throw new Error('未设置 GEMINI_API_KEY 或 ROUTER_LLM_API_KEY');
    return new GeminiRestClient(key, model || 'gemini-2.5-flash', timeoutMs);
  }

  if (provider === 'anthropic') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('未设置 ANTHROPIC_API_KEY 或 ROUTER_LLM_API_KEY');
    return new AnthropicRestClient(key, model || 'claude-3-5-haiku-latest', timeoutMs);
  }

  if (provider === 'pi') {
    return new PiStatelessClient(
      config.pi.binary,
      model || config.pi.model,
      thinking ?? config.pi.thinking,
      timeoutMs,
    );
  }

  // auto 自动选择优先级：自定义 OpenAI-compatible -> Gemini -> OpenAI -> Anthropic -> pi CLI 兜底
  if (process.env.ROUTER_LLM_API_KEY && (baseUrl || process.env.ROUTER_LLM_BASE_URL)) {
    return new OpenAiCompatibleClient(
      process.env.ROUTER_LLM_API_KEY,
      baseUrl || process.env.ROUTER_LLM_BASE_URL!,
      model || 'gpt-4o-mini',
      timeoutMs,
    );
  }
  if (process.env.GEMINI_API_KEY) {
    return new GeminiRestClient(process.env.GEMINI_API_KEY, model || 'gemini-2.5-flash', timeoutMs);
  }
  if (process.env.OPENAI_API_KEY) {
    return new OpenAiCompatibleClient(
      process.env.OPENAI_API_KEY,
      baseUrl || 'https://api.openai.com/v1',
      model || 'gpt-4o-mini',
      timeoutMs,
    );
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return new AnthropicRestClient(
      process.env.ANTHROPIC_API_KEY,
      model || 'claude-3-5-haiku-latest',
      timeoutMs,
    );
  }

  return new PiStatelessClient(
    config.pi.binary,
    model || config.pi.model,
    thinking ?? config.pi.thinking,
    timeoutMs,
  );
}
