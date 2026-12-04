import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, AgentRunRequest } from '../src/adapters/types.js';
import { RouterDispatcher } from '../src/app/dispatcher.js';
import { AppConfigSchema, loadConfig } from '../src/config/config.js';
import {
  maskSecret,
  parseDotEnv,
  readSecretEnvStatus,
  saveSecretEnvVars,
} from '../src/config/env-store.js';
import { discoverGitReposInDir } from '../src/discovery/workspace-scanner.js';
import { createDecisionClientFromConfig, probeDecisionClient } from '../src/router/decision-client.js';
import { createRouterLlmClient, describeRouterLlmResolution } from '../src/router/llm-client.js';
import { AuditRepo } from '../src/store/audit-repo.js';
import { openDatabase } from '../src/store/db.js';
import { SessionRepo } from '../src/store/session-repo.js';
import { WorkspaceRepo } from '../src/store/workspace-repo.js';

describe('Universal Config, EnvStore, Workspace Scan & Hot Reload', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix = 'ra-u-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  }

  it('parses and saves 0600 .env secrets with explicit env precedence and masking', () => {
    const parsed = parseDotEnv(`
      # comment
      OPENAI_API_KEY="sk-test-1234567890"
      export GEMINI_API_KEY='gm-abc'
      PLAIN_VAL=hello
    `);
    expect(parsed).toEqual({
      OPENAI_API_KEY: 'sk-test-1234567890',
      GEMINI_API_KEY: 'gm-abc',
      PLAIN_VAL: 'hello',
    });

    expect(maskSecret('short')).toBe('****');
    expect(maskSecret('sk-1234567890abcd')).toBe('sk-1...abcd');

    const dir = makeTempDir();
    const envPath = path.join(dir, '.env');
    saveSecretEnvVars({ OPENAI_API_KEY: 'sk-dotenv-key-9999' }, envPath);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(envPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const statusFromDotenv = readSecretEnvStatus(['OPENAI_API_KEY', 'GEMINI_API_KEY'], envPath);
    expect(statusFromDotenv.OPENAI_API_KEY).toMatchObject({
      configured: true,
      masked: 'sk-d...9999',
      source: 'dotenv',
    });
    expect(statusFromDotenv.GEMINI_API_KEY?.configured).toBe(false);

    // 进程级显式环境变量优先级应高于 .env
    vi.stubEnv('OPENAI_API_KEY', 'sk-explicit-env-1111');
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(cfgPath, '{}', 'utf-8');
    loadConfig(cfgPath);
    expect(process.env.OPENAI_API_KEY).toBe('sk-explicit-env-1111');

    // 清除密钥后应同步从 .env 和进程移除
    saveSecretEnvVars({ OPENAI_API_KEY: null }, envPath);
    expect(process.env.OPENAI_API_KEY).toBeUndefined();
  });

  it('supports custom baseUrl on Gemini/Anthropic and zero-key Ollama preset', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenUrls.push(url);
        if (url.includes('generateContent')) {
          return Response.json({
            candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          });
        }
        if (url.includes('/messages')) {
          return Response.json({
            content: [{ type: 'text', text: '{"ok":true}' }],
          });
        }
        return Response.json({
          choices: [{ message: { content: '{"ok":true}' } }],
        });
      }),
    );

    vi.stubEnv('GEMINI_API_KEY', 'gm-test');
    const gemCfg = AppConfigSchema.parse({
      routerLlm: { provider: 'gemini', baseUrl: 'https://gemini-proxy.example.com' },
    });
    await createRouterLlmClient(gemCfg).completeJson('s', 'u');
    expect(seenUrls[0]).toContain('https://gemini-proxy.example.com/v1beta/models/');

    vi.stubEnv('ANTHROPIC_API_KEY', 'ant-test');
    const antCfg = AppConfigSchema.parse({
      routerLlm: { provider: 'anthropic', baseUrl: 'https://claude-proxy.example.com/v1' },
    });
    await createRouterLlmClient(antCfg).completeJson('s', 'u');
    expect(seenUrls[1]).toBe('https://claude-proxy.example.com/v1/messages');

    const ollamaCfg = AppConfigSchema.parse({
      routerLlm: { provider: 'ollama' },
    });
    const ollamaRes = describeRouterLlmResolution(ollamaCfg);
    expect(ollamaRes.ready).toBe(true);
    expect(ollamaRes.label).toBe('ollama:qwen2.5:7b');
    await createRouterLlmClient(ollamaCfg).completeJson('s', 'u');
    expect(seenUrls[2]).toBe('http://127.0.0.1:11434/v1/chat/completions');
  });

  it('remains backward compatible with legacy config.json and discovers git repos in parent dir', () => {
    const dir = makeTempDir();
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        workspaces: [dir],
        pi: { binary: 'custom-pi', model: 'sonnet' },
      }),
      'utf-8',
    );
    const loaded = loadConfig(cfgPath);
    expect(loaded.pi.binary).toBe('custom-pi');
    expect(loaded.agent.default).toBe('pi');
    expect(loaded.decisionPreRouter.enabled).toBe(false);

    const parent = makeTempDir('ra-scan-');
    const repoA = path.join(parent, 'web-app');
    const repoB = path.join(parent, 'go-svc');
    const ignored = path.join(parent, 'node_modules', 'pkg');
    fs.mkdirSync(path.join(repoA, '.git'), { recursive: true });
    fs.writeFileSync(path.join(repoA, 'package.json'), '{"dependencies":{"react":"19"}}');
    fs.mkdirSync(repoB, { recursive: true });
    fs.writeFileSync(path.join(repoB, 'go.mod'), 'module example.com/svc');
    fs.mkdirSync(path.join(ignored, '.git'), { recursive: true });

    const discovered = discoverGitReposInDir(parent, 2);
    expect(discovered.map((d) => d.name)).toEqual(['go-svc', 'web-app']);
    expect(discovered.find((d) => d.name === 'web-app')?.techStack).toContain('React');
    expect(discovered.find((d) => d.name === 'go-svc')?.techStack).toContain('Go');
  });

  it('updates externalSessionId returned by downstream adapter and hot-reloads dispatcher config', async () => {
    const root = makeTempDir();
    const proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });

    const db = openDatabase(':memory:');
    const wsRepo = new WorkspaceRepo(db);
    const sessRepo = new SessionRepo(db);
    const auditRepo = new AuditRepo(db);
    const config = AppConfigSchema.parse({ workspaces: [proj] });

    const requests: AgentRunRequest[] = [];
    const adapter: AgentAdapter = {
      name: 'antigravity',
      async run(req) {
        requests.push(req);
        return {
          externalSessionId: 'downstream-real-id',
          assistantReply: 'ok',
          observedFiles: [],
          aborted: false,
          stopReason: 'stop',
        };
      },
      async attach() {
        return 0;
      },
      async healthCheck() {
        return { ok: true, detail: 'ok' };
      },
    };

    const dispatcher = new RouterDispatcher(
      config,
      wsRepo,
      sessRepo,
      auditRepo,
      {
        label: 'mock-v1',
        async completeJson(_sys, user) {
          if (user.includes('会话状态卡')) {
            return { title: 't', summary: 's', status: 'active', touchedModules: [] };
          }
          return {
            workspaceId: 'demo',
            action: 'new',
            sessionId: null,
            matchStrength: 'exact',
            ambiguity: 'none',
            evidence: [],
            reason: 'r',
            suggestedTitle: 't',
            runnerUp: null,
          };
        },
      },
      adapter,
    );

    const r1 = await dispatcher.dispatch('@demo /new 测试');
    expect(r1.session?.externalSessionId).toBe('downstream-real-id');
    expect(requests[0]?.isNewSession).toBe(true);

    dispatcher.reloadConfig(
      AppConfigSchema.parse({ workspaces: [proj], routerLlm: { provider: 'ollama', model: 'qwen3:8b' } }),
      {
        label: 'ollama:qwen3:8b',
        async completeJson() {
          return {};
        },
      },
    );
    expect(dispatcher.routerModelLabel).toBe('ollama:qwen3:8b');
    db.close();
  });

  it('probes SystemOne decision client connectivity (success and HTTP error)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn()
        .mockResolvedValueOnce(
          Response.json({
            model: 'decision-model',
            latency_ms: 42.5,
            answers: { is_ambiguous: { type: 'noul', noul: 0.01 } },
          }),
        )
        .mockResolvedValueOnce(new Response('Not Found', { status: 404 })),
    );

    vi.stubEnv('DASHSCOPE_API_KEY', 'sk-ds-test');
    const cfg = AppConfigSchema.parse({
      decisionPreRouter: {
        enabled: true,
        model: 'decision-model',
        baseUrl: 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      },
    });

    const client = createDecisionClientFromConfig(cfg)!;
    expect(client).not.toBeNull();

    const okRes = await probeDecisionClient(client, 'decision-model');
    expect(okRes.ok).toBe(true);
    expect(okRes.detail).toContain('服务端 42.5ms');

    const failRes = await probeDecisionClient(client, 'decision-model');
    expect(failRes.ok).toBe(false);
    expect(failRes.detail).toContain('404');
  });

  it('migrates legacy gemini-cli config fields to antigravity automatically', () => {
    const dir = makeTempDir('ra-migrate-cfg-');
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        workspaces: [dir],
        agent: {
          default: 'gemini-cli',
          workspaceOverrides: {
            'repo-a': 'gemini-cli',
            'repo-b': 'pi',
          },
          geminiCli: {
            binary: 'gemini',
            model: 'gemini-2.5-pro',
            approvalMode: 'yolo',
            extraArgs: ['--sandbox'],
          },
        },
      }),
    );

    const loaded = loadConfig(cfgPath);
    expect(loaded.agent.default).toBe('antigravity');
    expect(loaded.agent.workspaceOverrides).toEqual({
      'repo-a': 'antigravity',
      'repo-b': 'pi',
    });
    expect(loaded.agent.antigravity).toEqual({
      binary: 'agy',
      model: 'gemini-2.5-pro',
      mode: 'bypass',
      extraArgs: ['--sandbox'],
    });
  });
});
