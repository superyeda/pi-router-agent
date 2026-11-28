import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/config.js';
import { createDecisionClientFromConfig } from '../src/router/decision-client.js';
import { createRouterLlmClient, type RouterLlmClient } from '../src/router/llm-client.js';
import { openDatabase } from '../src/store/db.js';
import { RouterMetricsRepo } from '../src/store/router-metrics-repo.js';

const tmpDirs: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-metrics-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('Router model metrics', () => {
  it.each([
    ['openai', {
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    }],
    ['gemini', {
      candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 1, totalTokenCount: 14 },
    }],
    ['anthropic', {
      content: [{ type: 'text', text: '{"ok":true}' }],
      usage: { input_tokens: 3, cache_creation_input_tokens: 2, cache_read_input_tokens: 5, output_tokens: 4 },
    }],
  ] as const)('reads provider-reported usage from %s', async (provider, response) => {
    vi.stubEnv('ROUTER_LLM_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(response)));
    const config = loadConfig(path.join(tempDir(), 'config.json'));
    config.routerLlm.provider = provider;
    const report = vi.fn();
    await expect(createRouterLlmClient(config).completeJson('system', 'prompt', report)).resolves.toEqual({ ok: true });
    expect(report).toHaveBeenCalledExactlyOnceWith({ inputTokens: 10, outputTokens: 4, totalTokens: 14 });
  });

  it('extracts Pi reply and usage from JSONL (without double-counting agent events)', async () => {
    const dir = tempDir();
    const config = loadConfig(path.join(dir, 'config.json'));
    config.routerLlm.provider = 'pi';
    const bin = path.join(dir, 'pi-stub');
    config.pi.binary = bin;
    fs.writeFileSync(bin, `#!/usr/bin/env node
      const fs = require('node:fs');
      const os = require('node:os');
      if (!process.argv.includes('json') || !process.argv.includes('--no-session')) process.exit(1);
      if (fs.realpathSync(process.cwd()) !== fs.realpathSync(os.tmpdir())) process.exit(2);
      const message = { role: 'assistant', content: [{ type: 'text', text: '{"ok":true}' }],
        usage: { input:3, cacheRead:7, output:4, totalTokens:14 }, stopReason:'stop' };
      console.log(JSON.stringify({ type:'message_end', message }));
      console.log(JSON.stringify({ type:'agent_end', messages: [message] }));
    `, { mode: 0o755 });
    const report = vi.fn();
    await expect(createRouterLlmClient(config).completeJson('system', 'prompt', report)).resolves.toEqual({ ok: true });
    expect(report).toHaveBeenCalledExactlyOnceWith({ inputTokens: 10, outputTokens: 4, totalTokens: 14 });
  });

  it('persists totals per call category, preserving missing token data and failed calls', async () => {
    const dbPath = path.join(tempDir(), 'state.db');
    const db = openDatabase(dbPath);
    try {
      const repo = new RouterMetricsRepo(db);
      const listener = vi.fn();
      const unsubscribe = repo.subscribe(listener);
      const client: RouterLlmClient = {
        label: 'mock',
        async completeJson(_system, prompt, report) {
          if (prompt === 'known') report?.({ inputTokens: 10, outputTokens: 4, totalTokens: 14 });
          if (prompt === 'error') throw new Error('provider unavailable');
          return { ok: true };
        },
      };
      const routing = repo.track(client, 'routing');
      await expect(routing.completeJson('', 'known')).resolves.toEqual({ ok: true });
      await expect(routing.completeJson('', 'error')).rejects.toThrow('provider unavailable');
      expect(listener).toHaveBeenCalledTimes(2);
      unsubscribe();
      await repo.track(client, 'session_card').completeJson('', 'unknown');
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
    const reopened = openDatabase(dbPath);
    try {
      expect(new RouterMetricsRepo(reopened).summarize()).toEqual([
        {
          kind: 'routing',
          calls: 2,
          failedCalls: 1,
          reportedCalls: 1,
          inputTokens: 10,
          outputTokens: 4,
          totalTokens: 14,
          totalMs: expect.any(Number),
          lastMs: expect.any(Number),
          lastTokens: null,
          lastModel: 'mock',
        },
        {
          kind: 'session_card',
          calls: 1,
          failedCalls: 0,
          reportedCalls: 0,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          totalMs: expect.any(Number),
          lastMs: expect.any(Number),
          lastTokens: null,
          lastModel: 'mock',
        },
      ]);
    } finally {
      reopened.close();
    }
  });

  it('migrates legacy router_model_calls tables without model/created_at columns', () => {
    const dbPath = path.join(tempDir(), 'legacy.db');
    const initial = openDatabase(dbPath);
    initial.exec(`
      DROP TABLE router_model_calls;
      CREATE TABLE router_model_calls (
        kind TEXT NOT NULL,
        failed INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        total_tokens INTEGER
      );
      INSERT INTO router_model_calls VALUES ('routing', 0, 120, 10, 5, 15);
    `);
    initial.close();

    const migrated = openDatabase(dbPath);
    try {
      expect(new RouterMetricsRepo(migrated).summarize()).toEqual([
        {
          kind: 'routing',
          calls: 1,
          failedCalls: 0,
          reportedCalls: 1,
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          totalMs: 120,
          lastMs: 120,
          lastTokens: 15,
          lastModel: null,
        },
      ]);
    } finally {
      migrated.close();
    }
  });

  it('only sends DashScope enable_thinking=false on aliyuncs endpoints and omits it on standard OpenAI', async () => {
    vi.stubEnv('ROUTER_LLM_API_KEY', 'test-key');
    const seenBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return Response.json({
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        });
      }),
    );

    const cfgOpenAi = loadConfig(path.join(tempDir(), 'cfg1.json'));
    cfgOpenAi.routerLlm.provider = 'openai';
    expect(cfgOpenAi.routerLlm.thinking).toBe('off');
    await createRouterLlmClient(cfgOpenAi).completeJson('sys', 'usr');
    expect(seenBodies[0]?.enable_thinking).toBeUndefined();

    const cfgDashScope = loadConfig(path.join(tempDir(), 'cfg2.json'));
    cfgDashScope.routerLlm.provider = 'openai';
    cfgDashScope.routerLlm.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    await createRouterLlmClient(cfgDashScope).completeJson('sys', 'usr');
    expect(seenBodies[1]?.enable_thinking).toBe(false);

    const cfgLow = loadConfig(path.join(tempDir(), 'cfg3.json'));
    cfgLow.routerLlm.provider = 'openai';
    cfgLow.routerLlm.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    cfgLow.routerLlm.thinking = 'low';
    await createRouterLlmClient(cfgLow).completeJson('sys', 'usr');
    expect(seenBodies[2]?.enable_thinking).toBeUndefined();
  });

  it('uses optimal DashScope defaults on aliyuncs endpoints and tracks decision pre-router calls when enabled', async () => {
    vi.stubEnv('ROUTER_LLM_API_KEY', 'test-key');

    const cfgDashScope = loadConfig(path.join(tempDir(), 'cfg-ds.json'));
    cfgDashScope.routerLlm.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    cfgDashScope.decisionPreRouter.enabled = true;
    expect(createRouterLlmClient(cfgDashScope).label).toBe('openai:deepseek-v4.1-flash-1017');
    expect(createDecisionClientFromConfig(cfgDashScope)?.label).toBe('systemone:decision-model-preview');

    const cfgOpenAi = loadConfig(path.join(tempDir(), 'cfg-oai.json'));
    cfgOpenAi.routerLlm.provider = 'openai';
    cfgOpenAi.routerLlm.baseUrl = 'https://api.example.com/v1';
    expect(createRouterLlmClient(cfgOpenAi).label).toBe('openai:gpt-4o-mini');
    expect(createDecisionClientFromConfig(cfgOpenAi)).toBeNull();

    const db = openDatabase(path.join(tempDir(), 'decision-metrics.db'));
    try {
      const repo = new RouterMetricsRepo(db);
      const trackedDecision = repo.trackDecision({
        label: 'systemone:decision-model-preview',
        async decide(_payload, reportUsage) {
          reportUsage?.({ inputTokens: 120, outputTokens: 0, totalTokens: 120 });
          return { model: 'decision-model-preview', answers: {} };
        },
      });
      const trackedRouting = repo.track(
        {
          label: 'openai:deepseek-v4.1-flash-1017',
          async completeJson(_sys, _user, reportUsage) {
            reportUsage?.({ inputTokens: 200, outputTokens: 30, totalTokens: 230 });
            return { ok: true };
          },
        },
        'routing',
      );
      await trackedDecision.decide({ model: 'decision-model-preview', state: {}, questions: {} });
      await trackedRouting.completeJson('sys', 'usr');
      expect(repo.summarize()).toMatchObject([
        {
          kind: 'decision',
          calls: 1,
          failedCalls: 0,
          inputTokens: 120,
          outputTokens: 0,
          totalTokens: 120,
          lastTokens: 120,
          lastModel: 'systemone:decision-model-preview',
        },
        {
          kind: 'routing',
          calls: 1,
          failedCalls: 0,
          inputTokens: 200,
          outputTokens: 30,
          totalTokens: 230,
          lastTokens: 230,
          lastModel: 'openai:deepseek-v4.1-flash-1017',
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('migrates historical systemone calls stored under routing to decision', () => {
    const dbPath = path.join(tempDir(), 'systemone-migration.db');
    const initial = openDatabase(dbPath);
    initial.exec(`
      INSERT INTO router_model_calls (kind, model, failed, duration_ms, input_tokens, output_tokens, total_tokens, created_at)
      VALUES
        ('routing', 'systemone:decision-model-preview', 0, 280, 500, 0, 500, '2026-11-28T03:00:00.000Z'),
        ('routing', 'pi-cli:aliyun/qwen3.8-flash', 0, 4200, 1000, 300, 1300, '2026-11-28T03:00:05.000Z');
    `);
    initial.close();

    const reopened = openDatabase(dbPath);
    try {
      expect(new RouterMetricsRepo(reopened).summarize()).toMatchObject([
        {
          kind: 'decision',
          calls: 1,
          totalTokens: 500,
          totalMs: 280,
          lastModel: 'systemone:decision-model-preview',
        },
        {
          kind: 'routing',
          calls: 1,
          totalTokens: 1300,
          totalMs: 4200,
          lastModel: 'pi-cli:aliyun/qwen3.8-flash',
        },
      ]);
    } finally {
      reopened.close();
    }
  });
});
