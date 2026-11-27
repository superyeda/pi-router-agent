import { describe, expect, it } from 'vitest';
import { JsonlFramer } from '../src/adapters/jsonl-framer.js';

describe('JsonlFramer', () => {
  it('splits records strictly on LF and preserves U+2028/U+2029 inside JSON strings', () => {
    const framer = new JsonlFramer();
    const recordWithUnicodeSep = JSON.stringify({
      type: 'message_update',
      delta: 'line1\u2028line2\u2029end',
    });

    const payload = `${recordWithUnicodeSep}\r\n{"type":"agent_settled","aborted":false}\n`;
    const buf = Buffer.from(payload, 'utf-8');

    // 模拟跨字节流分片（含在多字节 UTF-8 字符中间断开）
    const out: string[] = [];
    for (let i = 0; i < buf.length; i += 7) {
      out.push(...framer.push(buf.subarray(i, i + 7)));
    }
    out.push(...framer.flush());

    expect(out).toHaveLength(2);
    expect(JSON.parse(out[0]!).delta).toBe('line1\u2028line2\u2029end');
    expect(JSON.parse(out[1]!).type).toBe('agent_settled');
  });
});
