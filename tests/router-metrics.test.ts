import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/config.js';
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
      if (!process.argv.includes('json') || !process.argv.includes('--no-session')) process.exit(1);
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
});
