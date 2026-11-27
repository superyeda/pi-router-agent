import { describe, expect, it } from 'vitest';
import {
  sliceInputViewport,
  stringWidth,
  truncateByWidth,
} from '../src/ui/split-terminal.js';

describe('SplitTerminal width & viewport helpers', () => {
  it('computes display widths accurately for mixed ASCII, CJK, and ANSI sequences', () => {
    expect(stringWidth('hello')).toBe(5);
    expect(stringWidth('帮我看看')).toBe(8);
    expect(stringWidth('ra> 帮我看看deskdrop')).toBe(20);
    expect(stringWidth('\x1b[32mra> \x1b[0m测试')).toBe(8);
  });

  it('keeps cursor inside viewport when Chinese input exceeds terminal width', () => {
    const chars = Array.from('帮我看看deskdrop项目是做什么的并且顺便检查一下登录报错');
    const vp = sliceInputViewport(chars, chars.length, 16);
    expect(stringWidth(vp.visible)).toBeLessThanOrEqual(16);
    expect(vp.cursorColOffset).toBeLessThanOrEqual(15);
    expect(vp.visible.endsWith('登录报错')).toBe(true);
  });

  it('truncates strings safely without exceeding maxCols', () => {
    const out = truncateByWidth('中文标题ABC测试', 7);
    expect(stringWidth(out)).toBeLessThanOrEqual(7);
    expect(out).toBe('中文标');
  });
});
