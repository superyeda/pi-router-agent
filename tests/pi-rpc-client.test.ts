import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPiRpcArgs,
  PiRpcClient,
  type PiRpcEvent,
} from '../src/adapters/pi-rpc-client.js';
import { PiConfigSchema } from '../src/config/config.js';

function createMockPiRpcScript(tmpDir: string): string {
  const scriptPath = path.join(tmpDir, 'mock-pi-rpc.mjs');
  fs.writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const uiResponses = [];

const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'extension_ui_response') {
    write({ type: 'ui_ack', id: msg.id, cancelled: !!msg.cancelled, value: msg.value ?? null });
    return;
  }

  const id = msg.id;
  switch (msg.type) {
    case 'get_state':
      write({
        id,
        type: 'response',
        command: 'get_state',
        success: true,
        data: {
          sessionId: 'mock-sess-1',
          thinkingLevel: 'medium',
          isStreaming: false,
          isCompacting: false,
        },
      });
      break;
    case 'get_commands':
      write({
        id,
        type: 'response',
        command: 'get_commands',
        success: true,
        data: {
          commands: [
            { name: 'skill:grill-me', description: 'Interview plan', source: 'skill' },
          ],
        },
      });
      break;
    case 'prompt':
      if (msg.message === '/ext-handled') {
        write({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } });
        return;
      }
      if (msg.message === '/need-ui') {
        write({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        write({ type: 'extension_ui_request', id: 'ui-1', method: 'confirm', title: 'Proceed?' });
        return;
      }
      write({ id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      write({ type: 'agent_start' });
      write({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Echo: ' + msg.message } });
      write({
        type: 'message_end',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Echo: ' + msg.message }], stopReason: 'stop' },
      });
      write({ type: 'agent_settled', aborted: false });
      break;
    case 'compact':
      write({
        id,
        type: 'response',
        command: 'compact',
        success: true,
        data: { summary: 'Compacted summary', tokensBefore: 5000, estimatedTokensAfter: 1200 },
      });
      break;
    default:
      write({ id, type: 'response', command: msg.type, success: false, error: 'Unsupported: ' + msg.type });
  }
});

rl.on('close', () => {
  process.exit(0);
});
`,
    { mode: 0o755 },
  );
  return scriptPath;
}

describe('PiRpcClient', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds RPC CLI args with --approve and session flags', () => {
    const cfg = PiConfigSchema.parse({ binary: 'pi', model: 'sonnet', approveProjectResources: true });
    const args = buildPiRpcArgs(cfg, {
      cwd: '/tmp/ws',
      externalSessionId: 'ext-1',
      title: 'Test',
    });
    expect(args).toEqual([
      '--mode',
      'rpc',
      '--session-id',
      'ext-1',
      '--name',
      'Test',
      '--approve',
      '--model',
      'sonnet',
    ]);
  });

  it('correlates concurrent commands, streams prompt events, and auto-cancels UI dialogs when headless', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-rpc-'));
    tmpDirs.push(tmp);
    const script = createMockPiRpcScript(tmp);
    const cfg = PiConfigSchema.parse({ binary: script });
    const client = new PiRpcClient(cfg, { cwd: tmp, externalSessionId: 'ext-1' });

    const events: PiRpcEvent[] = [];
    const unsub = client.subscribe((e) => events.push(e));

    const [state, cmds] = await Promise.all([client.getState(), client.getCommands()]);
    expect(state.sessionId).toBe('mock-sess-1');
    expect(cmds[0]?.command).toBe('/skill:grill-me');

    const handledResp = await client.prompt('/ext-handled');
    expect(handledResp.disposition).toBe('handled');

    const promptResp = await client.prompt('/skill:grill-me hello');
    expect(promptResp.disposition).toBe('started');

    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === 'agent_settled')) resolve();
        else setTimeout(check, 15);
      };
      check();
    });

    // 无前端 UI 接管时，extension_ui_request dialog 应自动回复 cancelled: true 防止阻塞
    await client.prompt('/need-ui');
    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === 'ui_ack' && e.cancelled === true)) resolve();
        else setTimeout(check, 15);
      };
      check();
    });

    // 开启 UI 接管后，请求应被缓存并允许手动回复
    client.setUiHandlerActive(true);
    await client.prompt('/need-ui');
    await new Promise<void>((resolve) => {
      const check = () => {
        if (client.getPendingDialogRequests().length === 1) resolve();
        else setTimeout(check, 15);
      };
      check();
    });
    client.respondExtensionUi({ type: 'extension_ui_response', id: 'ui-1', value: 'yes' });
    expect(client.getPendingDialogRequests()).toHaveLength(0);

    unsub();
    await client.close();
  });
});
