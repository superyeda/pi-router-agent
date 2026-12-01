import { afterEach, describe, expect, it } from 'vitest';
import { EmbeddedTerminalManager } from '../electron/embedded-terminal-manager.js';
import type { DesktopEvent } from '../shared/ipc-types.js';

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  stepMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('EmbeddedTerminalManager (POSIX PTY bridge)', () => {
  const managers: EmbeddedTerminalManager[] = [];

  afterEach(async () => {
    while (managers.length > 0) {
      const mgr = managers.pop();
      if (mgr) {
        await mgr.disposeAll();
      }
    }
  });

  it('spawns interactive process in PTY, relays output, supports resize/replay, and exits cleanly', async () => {
    const events: DesktopEvent[] = [];
    const manager = new EmbeddedTerminalManager((event) => {
      events.push(event);
    });
    managers.push(manager);

    const script = [
      'const report = (tag) => process.stdout.write(`${tag}:${process.stdout.columns}x${process.stdout.rows}\\n`);',
      'report("READY");',
      'process.stdout.on("resize", () => report("RESIZED"));',
      'process.stdin.setEncoding("utf8");',
      'let buf = "";',
      'process.stdin.on("data", (chunk) => {',
      '  buf += chunk;',
      '  let idx;',
      '  while ((idx = buf.indexOf("\\n")) !== -1) {',
      '    const line = buf.slice(0, idx).replace(/\\r$/, "");',
      '    buf = buf.slice(idx + 1);',
      '    if (line === "QUIT") { process.stdout.write("BYE\\n"); process.exit(0); }',
      '    if (line) process.stdout.write(`ECHO:${line}\\n`);',
      '  }',
      '});',
    ].join('\n');

    const opened = manager.open({
      sessionId: 's-pty-1',
      spec: {
        binary: process.execPath,
        args: ['-e', script],
        cwd: process.cwd(),
      },
      cols: 90,
      rows: 28,
    });
    expect(opened.ok).toBe(true);

    const getOutput = (): string =>
      events
        .filter((e): e is Extract<DesktopEvent, { type: 'terminal:data' }> => e.type === 'terminal:data')
        .map((e) => e.payload.data)
        .join('');

    await waitForCondition(() => getOutput().includes('READY:90x28'));

    const writeRes = manager.write('s-pty-1', 'hello-pty\n');
    expect(writeRes.ok).toBe(true);
    await waitForCondition(() => getOutput().includes('ECHO:hello-pty'));

    const resizeRes = manager.resize('s-pty-1', 120, 42);
    expect(resizeRes.ok).toBe(true);
    await waitForCondition(() => getOutput().includes('RESIZED:120x42'));

    // 重新 open 已有存活终端应返回历史回放缓存并更新尺寸
    const reopened = manager.open({
      sessionId: 's-pty-1',
      spec: {
        binary: process.execPath,
        args: ['-e', script],
        cwd: process.cwd(),
      },
      cols: 120,
      rows: 42,
    });
    expect(reopened.ok).toBe(true);
    expect(reopened.replay).toContain('ECHO:hello-pty');

    manager.write('s-pty-1', 'QUIT\n');
    await waitForCondition(() =>
      events.some(
        (e) =>
          e.type === 'terminal:exit' &&
          e.payload.sessionId === 's-pty-1' &&
          e.payload.exitCode === 0,
      ),
    );
  });

  it('force-closes active PTY cleanly when close() is invoked', async () => {
    const events: DesktopEvent[] = [];
    const manager = new EmbeddedTerminalManager((event) => {
      events.push(event);
    });
    managers.push(manager);

    manager.open({
      sessionId: 's-pty-2',
      spec: {
        binary: process.execPath,
        args: ['-e', 'process.stdout.write("ALIVE\\n"); setInterval(() => {}, 1000);'],
        cwd: process.cwd(),
      },
      cols: 80,
      rows: 24,
    });

    await waitForCondition(() =>
      events.some((e) => e.type === 'terminal:data' && e.payload.data.includes('ALIVE')),
    );

    const closeRes = await manager.close('s-pty-2');
    expect(closeRes.ok).toBe(true);

    await waitForCondition(() =>
      events.some((e) => e.type === 'terminal:exit' && e.payload.sessionId === 's-pty-2'),
    );
  });
});
