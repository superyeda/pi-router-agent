import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { type AgentAttachSpec, JsonlFramer } from 'pi-router-agent/core';
import type { DesktopEvent } from '../shared/ipc-types.js';

const MAX_REPLAY_CHARS = 64 * 1024;

// 使用 Python 标准库实现零编译依赖的 POSIX PTY 宿主桥接，通过 JSONL+Base64 保证二进制与 UTF-8 安全
const PYTHON_PTY_BRIDGE = String.raw`
import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios

spec = json.loads(os.environ["RA_PTY_SPEC"])
master_fd, slave_fd = pty.openpty()

def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except Exception:
        pass

set_winsize(slave_fd, int(spec.get("rows", 30)), int(spec.get("cols", 100)))

def preexec():
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except Exception:
        pass

env = os.environ.copy()
env.pop("RA_PTY_SPEC", None)
env.setdefault("TERM", "xterm-256color")
env.setdefault("COLORTERM", "truecolor")
env.setdefault("LANG", "en_US.UTF-8")

cmd = [spec["binary"], *spec.get("args", [])]
proc = subprocess.Popen(
    cmd,
    cwd=spec.get("cwd") or None,
    stdin=slave_fd,
    stdout=slave_fd,
    stderr=slave_fd,
    env=env,
    preexec_fn=preexec,
    close_fds=True,
)
os.close(slave_fd)

stdin_fd = sys.stdin.fileno()
stdin_buf = b""
stdin_open = True
os.set_blocking(master_fd, False)
os.set_blocking(stdin_fd, False)

def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def terminate_child():
    if proc.poll() is not None:
        return
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except Exception:
        try:
            proc.terminate()
        except Exception:
            pass

while True:
    watch = [master_fd]
    if stdin_open:
        watch.append(stdin_fd)
    try:
        rlist, _, _ = select.select(watch, [], [], 0.1)
    except InterruptedError:
        continue

    if master_fd in rlist:
        try:
            chunk = os.read(master_fd, 16384)
        except OSError:
            chunk = b""
        if chunk:
            emit({"type": "data", "data": base64.b64encode(chunk).decode("ascii")})
        else:
            break

    if stdin_open and stdin_fd in rlist:
        try:
            in_chunk = os.read(stdin_fd, 16384)
        except OSError:
            in_chunk = b""
        if not in_chunk:
            stdin_open = False
            terminate_child()
        else:
            stdin_buf += in_chunk
            while b"\n" in stdin_buf:
                line, stdin_buf = stdin_buf.split(b"\n", 1)
                if not line.strip():
                    continue
                try:
                    msg = json.loads(line.decode("utf-8"))
                except Exception:
                    continue
                mtype = msg.get("type")
                if mtype == "input":
                    raw = base64.b64decode(msg.get("data", ""))
                    if raw:
                        os.write(master_fd, raw)
                elif mtype == "resize":
                    set_winsize(master_fd, int(msg.get("rows", 30)), int(msg.get("cols", 100)))
                    try:
                        os.killpg(os.getpgid(proc.pid), signal.SIGWINCH)
                    except Exception:
                        pass
                elif mtype == "close":
                    terminate_child()

    if proc.poll() is not None:
        # 排干最后残留输出
        while True:
            try:
                tail = os.read(master_fd, 16384)
            except OSError:
                break
            if not tail:
                break
            emit({"type": "data", "data": base64.b64encode(tail).decode("ascii")})
        break

try:
    os.close(master_fd)
except OSError:
    pass

exit_code = proc.wait()
emit({"type": "exit", "code": exit_code})
`;

interface TerminalEntry {
  sessionId: string;
  child: ChildProcessWithoutNullStreams;
  replayBuffer: string;
  alive: boolean;
  exitCode: number | null;
}

export class EmbeddedTerminalManager {
  private readonly entries = new Map<string, TerminalEntry>();

  constructor(
    private readonly emitEvent: (event: DesktopEvent) => void,
    private readonly pythonBinary = process.env.ROUTER_PYTHON_BIN || 'python3',
  ) {}

  open(params: {
    sessionId: string;
    spec: AgentAttachSpec;
    cols: number;
    rows: number;
  }): { ok: boolean; replay: string } {
    const existing = this.entries.get(params.sessionId);
    if (existing && existing.alive) {
      this.resize(params.sessionId, params.cols, params.rows);
      return { ok: true, replay: existing.replayBuffer };
    }

    if (existing) {
      this.entries.delete(params.sessionId);
    }

    const cols = Math.max(20, Math.min(400, Math.floor(params.cols || 100)));
    const rows = Math.max(8, Math.min(160, Math.floor(params.rows || 30)));

    const child = spawn(this.pythonBinary, ['-u', '-c', PYTHON_PTY_BRIDGE], {
      cwd: params.spec.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        RA_PTY_SPEC: JSON.stringify({
          binary: params.spec.binary,
          args: params.spec.args,
          cwd: params.spec.cwd,
          cols,
          rows,
        }),
      },
    });

    const entry: TerminalEntry = {
      sessionId: params.sessionId,
      child,
      replayBuffer: '',
      alive: true,
      exitCode: null,
    };
    this.entries.set(params.sessionId, entry);

    const framer = new JsonlFramer();
    const handleLines = (lines: string[]) => {
      for (const line of lines) {
        let msg: { type?: string; data?: string; code?: number };
        try {
          msg = JSON.parse(line) as { type?: string; data?: string; code?: number };
        } catch {
          continue;
        }
        if (msg.type === 'data' && typeof msg.data === 'string') {
          const text = Buffer.from(msg.data, 'base64').toString('utf-8');
          if (!text) continue;
          entry.replayBuffer += text;
          if (entry.replayBuffer.length > MAX_REPLAY_CHARS) {
            entry.replayBuffer = entry.replayBuffer.slice(-MAX_REPLAY_CHARS);
          }
          this.emitEvent({
            type: 'terminal:data',
            payload: { sessionId: params.sessionId, data: text },
          });
        } else if (msg.type === 'exit') {
          entry.exitCode = typeof msg.code === 'number' ? msg.code : 0;
        }
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      handleLines(framer.push(chunk));
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const errText = chunk.toString('utf-8');
      if (!errText.trim()) return;
      this.emitEvent({
        type: 'terminal:data',
        payload: { sessionId: params.sessionId, data: `\r\n\x1b[31m${errText}\x1b[0m\r\n` },
      });
    });

    child.on('error', (err) => {
      entry.alive = false;
      this.emitEvent({
        type: 'terminal:exit',
        payload: { sessionId: params.sessionId, exitCode: -1, error: err.message },
      });
    });

    child.on('close', (code) => {
      handleLines(framer.flush());
      entry.alive = false;
      const finalCode = entry.exitCode ?? code ?? 0;
      if (this.entries.get(params.sessionId) === entry) {
        this.entries.delete(params.sessionId);
      }
      this.emitEvent({
        type: 'terminal:exit',
        payload: { sessionId: params.sessionId, exitCode: finalCode },
      });
    });

    return { ok: true, replay: '' };
  }

  write(sessionId: string, data: string): { ok: boolean } {
    const entry = this.entries.get(sessionId);
    if (!entry || !entry.alive || !entry.child.stdin.writable) {
      return { ok: false };
    }
    const b64 = Buffer.from(data, 'utf-8').toString('base64');
    entry.child.stdin.write(`${JSON.stringify({ type: 'input', data: b64 })}\n`);
    return { ok: true };
  }

  resize(sessionId: string, cols: number, rows: number): { ok: boolean } {
    const entry = this.entries.get(sessionId);
    if (!entry || !entry.alive || !entry.child.stdin.writable) {
      return { ok: false };
    }
    const safeCols = Math.max(20, Math.min(400, Math.floor(cols)));
    const safeRows = Math.max(8, Math.min(160, Math.floor(rows)));
    entry.child.stdin.write(
      `${JSON.stringify({ type: 'resize', cols: safeCols, rows: safeRows })}\n`,
    );
    return { ok: true };
  }

  async close(sessionId: string): Promise<{ ok: boolean }> {
    const entry = this.entries.get(sessionId);
    if (!entry) return { ok: false };
    this.entries.delete(sessionId);
    await this.terminateEntry(entry);
    return { ok: true };
  }

  async disposeAll(): Promise<void> {
    const list = Array.from(this.entries.values());
    this.entries.clear();
    await Promise.allSettled(list.map((e) => this.terminateEntry(e)));
  }

  private terminateEntry(entry: TerminalEntry): Promise<void> {
    if (!entry.alive) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        resolve();
      };

      entry.child.once('close', done);

      try {
        if (entry.child.stdin.writable) {
          entry.child.stdin.write(`${JSON.stringify({ type: 'close' })}\n`);
          entry.child.stdin.end();
        }
      } catch {
        // ignore
      }

      const termTimer = setTimeout(() => {
        if (entry.alive) {
          try {
            entry.child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }, 600);
      termTimer.unref?.();

      const killTimer = setTimeout(() => {
        if (entry.alive) {
          try {
            entry.child.kill('SIGKILL');
          } catch {
            // ignore
          }
          done();
        }
      }, 1_500);
      killTimer.unref?.();
    });
  }
}
