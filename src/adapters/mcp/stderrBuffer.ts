import { redactMcpSecrets, revealMcpHiddenChars } from "@core/mcp";

/**
 * Keeps the tail of a process's error output for the debug log and error messages. The raw
 * tail is longer than the shown one by the longest secret, so a secret cut at the start of
 * the buffer is dropped instead of shown in part; text is masked before it is clipped and revealed after.
 */
export class McpStderrBuffer {
  private raw = "";
  private truncated = false;
  private readonly margin: number;

  constructor(
    private readonly limit: number,
    private readonly secrets: readonly string[],
  ) {
    this.margin = Math.max(0, ...secrets.map((secret) => secret.length));
  }

  append(chunk: string): void {
    this.raw += chunk;
    const capacity = this.limit + this.margin;
    if (this.raw.length > capacity) {
      this.raw = this.raw.slice(-capacity);
      this.truncated = true;
    }
  }

  text(): string {
    const masked = redactMcpSecrets(this.raw.replace(/\r\n/g, "\n"), this.secrets);
    const safe = this.truncated ? masked.slice(this.margin) : masked;
    return revealMcpHiddenChars(safe.slice(-this.limit), true);
  }

  lastLine(): string {
    const lines = this.text()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.at(-1) ?? "";
  }
}
