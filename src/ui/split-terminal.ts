import readline from 'node:readline';
import pc from 'picocolors';

/**
 * 计算单个 Unicode 码点在等宽终端中的显示列宽（兼容 CJK 全角字符）。
 */
export function codePointWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // 常见组合音标
  if (cp >= 0x0300 && cp <= 0x036f) return 0;

  // CJK 统一表意文字、全角标点、假名、韩文及常用 Emoji 区间
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

const ANSI_REGEX = /\x1b\[[0-9;?]*[a-zA-Z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

export function stringWidth(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (const ch of plain) {
    width += codePointWidth(ch.codePointAt(0) ?? 0);
  }
  return width;
}

/**
 * 按终端可视列宽裁剪输入栏内容，确保光标始终处于可见窗口内。
 */
export function sliceInputViewport(
  chars: string[],
  cursorIndex: number,
  maxCols: number,
): { visible: string; cursorColOffset: number } {
  if (maxCols <= 1) {
    return { visible: '', cursorColOffset: 0 };
  }

  const widths = chars.map((ch) => codePointWidth(ch.codePointAt(0) ?? 0));
  const totalWidth = widths.reduce((a, b) => a + b, 0);
  const cursorWidth = widths.slice(0, cursorIndex).reduce((a, b) => a + b, 0);

  if (totalWidth < maxCols) {
    return { visible: chars.join(''), cursorColOffset: cursorWidth };
  }

  // 从光标向左尽量保留内容，保证光标可见
  let start = cursorIndex;
  let usedLeft = 0;
  const budgetLeft = Math.max(1, maxCols - 2);
  while (start > 0 && usedLeft + widths[start - 1]! <= budgetLeft) {
    start -= 1;
    usedLeft += widths[start]!;
  }

  let end = cursorIndex;
  let usedTotal = usedLeft;
  while (end < chars.length && usedTotal + widths[end]! < maxCols) {
    usedTotal += widths[end]!;
    end += 1;
  }

  return {
    visible: chars.slice(start, end).join(''),
    cursorColOffset: usedLeft,
  };
}

export function truncateByWidth(text: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  let width = 0;
  let out = '';
  for (const ch of text) {
    const w = codePointWidth(ch.codePointAt(0) ?? 0);
    if (width + w > maxCols) break;
    width += w;
    out += ch;
  }
  return out;
}

export interface SplitTerminalOptions {
  promptLabel?: string;
  onSubmit: (line: string) => void;
  onExit: () => void;
}

/**
 * 上下分离式终端界面：
 * - 行 1 .. (rows - 2)：独立滚动输出区（路由回执、后台任务进度、结果通知、查询命令输出）
 * - 行 rows - 1：固定状态分隔栏（实时显示 running / queued / done 统计）
 * - 行 rows：固定底部输入栏（支持中英文宽字符、历史记录、光标编辑，永不被后台输出打断）
 */
export class SplitTerminal {
  private readonly promptLabel: string;
  private readonly plainPromptWidth: number;
  private chars: string[] = [];
  private cursor = 0;
  private history: string[] = [];
  private historyIndex = -1;
  private statusText = '就绪 · 直接输入需求即可并发派发';
  private active = false;
  private suspended = false;
  private streamBuffer = '';

  private readonly onKeypressBound: (str: string | undefined, key: readline.Key) => void;
  private readonly onResizeBound: () => void;

  constructor(private readonly options: SplitTerminalOptions) {
    this.promptLabel = options.promptLabel ?? pc.bold(pc.green('ra> '));
    this.plainPromptWidth = stringWidth(this.promptLabel);
    this.onKeypressBound = (str, key) => this.handleKeypress(str, key);
    this.onResizeBound = () => this.handleResize();
  }

  static isSupported(): boolean {
    return (
      Boolean(process.stdin.isTTY) &&
      Boolean(process.stdout.isTTY) &&
      (process.stdout.rows ?? 0) >= 8
    );
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.suspended = false;

    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on('keypress', this.onKeypressBound);
    process.stdout.on('resize', this.onResizeBound);

    this.setupLayout(true);
  }

  setStatus(text: string): void {
    this.statusText = text;
    if (this.active && !this.suspended) {
      this.renderStatusAndInput();
    }
  }

  /**
   * 向独立上方输出区追加多行内容，不影响底部输入栏和光标位置。
   */
  writeOutput(text: string): void {
    if (!this.active || this.suspended) {
      process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
      return;
    }

    const topRows = this.getOutputRows();
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    // 去掉末尾空换行避免多余空行
    if (lines.length > 1 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    let seq = '\x1b[?25l'; // 隐藏光标减少闪烁
    seq += `\x1b[${topRows};1H`;
    for (const line of lines) {
      seq += `\n\x1b[2K${line}`;
    }
    process.stdout.write(seq);
    this.renderStatusAndInput();
    process.stdout.write('\x1b[?25h');
  }

  /**
   * 面向实时流式文字：按行缓冲刷入上方输出区，避免碎片高频重绘。
   */
  writeStreamDelta(prefix: string, delta: string): void {
    this.streamBuffer += delta;
    const parts = this.streamBuffer.split('\n');
    if (parts.length > 1) {
      const complete = parts.slice(0, -1).map((line) => `${prefix}${line}`);
      this.streamBuffer = parts[parts.length - 1] ?? '';
      this.writeOutput(complete.join('\n'));
    }
  }

  flushStreamBuffer(prefix: string): void {
    if (this.streamBuffer.trim()) {
      this.writeOutput(`${prefix}${this.streamBuffer}`);
    }
    this.streamBuffer = '';
  }

  /**
   * 临时暂停分屏以运行全屏/交互式组件（如 @clack/prompts 歧义选择或 pi 原生 TUI）。
   */
  async suspendForInteractive<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.active) {
      return fn();
    }

    this.suspended = true;
    process.stdin.off('keypress', this.onKeypressBound);
    process.stdout.off('resize', this.onResizeBound);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false);
    }

    // 恢复全屏滚动区域并清掉底部状态/输入栏
    const rows = this.getRows();
    process.stdout.write(`\x1b[r\x1b[${rows - 1};1H\x1b[2K\x1b[${rows};1H\x1b[2K\x1b[${rows - 1};1H`);

    try {
      return await fn();
    } finally {
      this.suspended = false;
      if (this.active) {
        readline.emitKeypressEvents(process.stdin);
        if (process.stdin.isTTY) {
          process.stdin.setRawMode(true);
        }
        process.stdin.resume();
        process.stdin.on('keypress', this.onKeypressBound);
        process.stdout.on('resize', this.onResizeBound);
        this.setupLayout(false);
      }
    }
  }

  destroy(): void {
    if (!this.active) return;
    this.active = false;
    this.suspended = false;
    process.stdin.off('keypress', this.onKeypressBound);
    process.stdout.off('resize', this.onResizeBound);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false);
    }
    process.stdin.pause();

    const rows = this.getRows();
    process.stdout.write(`\x1b[r\x1b[${rows};1H\x1b[2K\x1b[?25h\n`);
  }

  private getRows(): number {
    return Math.max(8, process.stdout.rows ?? 24);
  }

  private getCols(): number {
    return Math.max(40, process.stdout.columns ?? 80);
  }

  private getOutputRows(): number {
    return Math.max(4, this.getRows() - 2);
  }

  private setupLayout(clearScreen: boolean): void {
    const topRows = this.getOutputRows();
    let seq = '';
    if (clearScreen) {
      seq += '\x1b[2J\x1b[H';
    }
    // 设定上方输出滚动区域为第 1 行到 rows - 2 行
    seq += `\x1b[1;${topRows}r`;
    process.stdout.write(seq);
    this.renderStatusAndInput();
  }

  private handleResize(): void {
    if (!this.active || this.suspended) return;
    this.setupLayout(false);
  }

  private renderStatusAndInput(): void {
    const rows = this.getRows();
    const cols = this.getCols();
    const statusRow = rows - 1;
    const inputRow = rows;

    const plainStatus = truncateByWidth(` ${this.statusText} `, cols - 4);
    const padLen = Math.max(0, cols - stringWidth(plainStatus) - 2);
    const statusBar = pc.bgBlack(pc.cyan(`──${plainStatus}${'─'.repeat(padLen)}`));

    const inputMaxCols = Math.max(8, cols - this.plainPromptWidth);
    const { visible, cursorColOffset } = sliceInputViewport(
      this.chars,
      this.cursor,
      inputMaxCols,
    );
    const cursorCol = this.plainPromptWidth + cursorColOffset + 1;

    const seq =
      `\x1b[${statusRow};1H\x1b[2K${statusBar}` +
      `\x1b[${inputRow};1H\x1b[2K${this.promptLabel}${visible}` +
      `\x1b[${inputRow};${cursorCol}H`;
    process.stdout.write(seq);
  }

  private handleKeypress(str: string | undefined, key: readline.Key | undefined): void {
    if (!this.active || this.suspended) return;

    if (key?.ctrl && key.name === 'c') {
      this.options.onExit();
      return;
    }
    if (key?.ctrl && key.name === 'd' && this.chars.length === 0) {
      this.options.onExit();
      return;
    }

    if (key?.name === 'return' || key?.name === 'enter') {
      const submitted = this.chars.join('').trim();
      this.chars = [];
      this.cursor = 0;
      this.historyIndex = -1;
      if (submitted) {
        this.history.unshift(submitted);
        if (this.history.length > 100) this.history.pop();
      }
      this.renderStatusAndInput();
      if (submitted) {
        this.options.onSubmit(submitted);
      }
      return;
    }

    if (key?.name === 'backspace') {
      if (this.cursor > 0) {
        this.chars.splice(this.cursor - 1, 1);
        this.cursor -= 1;
        this.renderStatusAndInput();
      }
      return;
    }

    if (key?.name === 'delete') {
      if (this.cursor < this.chars.length) {
        this.chars.splice(this.cursor, 1);
        this.renderStatusAndInput();
      }
      return;
    }

    if (key?.name === 'left') {
      if (this.cursor > 0) {
        this.cursor -= 1;
        this.renderStatusAndInput();
      }
      return;
    }

    if (key?.name === 'right') {
      if (this.cursor < this.chars.length) {
        this.cursor += 1;
        this.renderStatusAndInput();
      }
      return;
    }

    if (key?.name === 'home' || (key?.ctrl && key.name === 'a')) {
      this.cursor = 0;
      this.renderStatusAndInput();
      return;
    }

    if (key?.name === 'end' || (key?.ctrl && key.name === 'e')) {
      this.cursor = this.chars.length;
      this.renderStatusAndInput();
      return;
    }

    if (key?.ctrl && key.name === 'u') {
      this.chars = [];
      this.cursor = 0;
      this.renderStatusAndInput();
      return;
    }

    if (key?.ctrl && key.name === 'w') {
      while (this.cursor > 0 && this.chars[this.cursor - 1] === ' ') {
        this.chars.splice(this.cursor - 1, 1);
        this.cursor -= 1;
      }
      while (this.cursor > 0 && this.chars[this.cursor - 1] !== ' ') {
        this.chars.splice(this.cursor - 1, 1);
        this.cursor -= 1;
      }
      this.renderStatusAndInput();
      return;
    }

    if (key?.name === 'up') {
      if (this.history.length > 0 && this.historyIndex + 1 < this.history.length) {
        this.historyIndex += 1;
        this.chars = Array.from(this.history[this.historyIndex]!);
        this.cursor = this.chars.length;
        this.renderStatusAndInput();
      }
      return;
    }

    if (key?.name === 'down') {
      if (this.historyIndex > 0) {
        this.historyIndex -= 1;
        this.chars = Array.from(this.history[this.historyIndex]!);
        this.cursor = this.chars.length;
      } else {
        this.historyIndex = -1;
        this.chars = [];
        this.cursor = 0;
      }
      this.renderStatusAndInput();
      return;
    }

    // 常规可打印字符（支持中文输入法一次提交多个字符及粘贴文本）
    if (str && !key?.ctrl && !key?.meta) {
      const printable = Array.from(str).filter((ch) => {
        const cp = ch.codePointAt(0) ?? 0;
        return cp >= 0x20 && cp !== 0x7f;
      });
      if (printable.length > 0) {
        this.chars.splice(this.cursor, 0, ...printable);
        this.cursor += printable.length;
        this.renderStatusAndInput();
      }
    }
  }
}
