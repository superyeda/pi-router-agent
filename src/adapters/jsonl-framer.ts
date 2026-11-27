import { StringDecoder } from 'node:string_decoder';

/**
 * 严格按 LF (\n) 切分的 JSONL 流分帧器。
 * 遵循 pi docs/json.md 规范：不使用 Node readline，避免将 JSON 字符串内合法的
 * Unicode 行/段分隔符 (\u2028 / \u2029) 错误地拆分为记录边界。
 */
export class JsonlFramer {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';

  push(chunk: Buffer | string): string[] {
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const lines: string[] = [];

    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      let record = this.buffer.slice(0, newlineIndex);
      if (record.endsWith('\r')) {
        record = record.slice(0, -1);
      }
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (record.length > 0) {
        lines.push(record);
      }
      newlineIndex = this.buffer.indexOf('\n');
    }

    return lines;
  }

  flush(): string[] {
    this.buffer += this.decoder.end();
    const lines: string[] = [];
    if (this.buffer.length > 0) {
      let tail = this.buffer;
      if (tail.endsWith('\r')) tail = tail.slice(0, -1);
      if (tail.length > 0) lines.push(tail);
      this.buffer = '';
    }
    return lines;
  }
}
