const NEWLINE = 0x0a;

/**
 * Splits a byte stream into UTF-8 lines without a trailing carriage return. A line longer
 * than the limit is emitted once as its first `limit + 1` bytes and the rest of it is
 * discarded up to the next newline, so a stream without newlines never grows the buffer; `end` delivers a final unterminated line.
 */
export class McpLineFramer {
  private parts: Uint8Array[] = [];
  private size = 0;
  private discarding = false;

  constructor(
    private readonly limit: number,
    private readonly emit: (line: string) => void,
  ) {}

  push(chunk: Uint8Array): void {
    let start = 0;
    while (start <= chunk.length) {
      const newline = chunk.indexOf(NEWLINE, start);
      const end = newline === -1 ? chunk.length : newline;
      if (!this.discarding) this.append(chunk.subarray(start, end));
      if (newline === -1) return;
      this.finishLine();
      start = newline + 1;
    }
  }

  end(): void {
    if (!this.discarding && this.size > 0) this.flush();
    this.discarding = false;
  }

  private append(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    if (this.size + bytes.length <= this.limit) {
      this.parts.push(bytes.slice());
      this.size += bytes.length;
      return;
    }
    this.parts.push(bytes.slice(0, this.limit + 1 - this.size));
    this.flush();
    this.discarding = true;
  }

  private finishLine(): void {
    if (this.discarding) {
      this.discarding = false;
      return;
    }
    this.flush();
  }

  private flush(): void {
    const joined = new Uint8Array(this.parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of this.parts) {
      joined.set(part, offset);
      offset += part.length;
    }
    this.parts = [];
    this.size = 0;
    const line = new TextDecoder().decode(joined);
    this.emit(line.endsWith("\r") ? line.slice(0, -1) : line);
  }
}
