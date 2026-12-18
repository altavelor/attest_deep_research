import { MCP_HANDLE_TEXT_CHARS, MCP_RESULT_HANDLES } from "@core/mcp";
import type { McpSourceOrigin } from "@core/model";

export interface McpResultHandle {
  origin: McpSourceOrigin;
  embed: boolean;
  title: string;
  text: string;
  args: Record<string, unknown>;
}

/**
 * Keeps the full text of the latest results of source servers under handles the model can name, at
 * most `MCP_RESULT_HANDLES` of them and `MCP_HANDLE_TEXT_CHARS` characters in all. The oldest
 * handles are dropped first, so a handle that is no longer held reads as unknown. It also counts the
 * distinct texts the run saved to the index with the size each was kept at, and which of them it saved on its own.
 */
export class McpResultHandles {
  private readonly entries = new Map<string, McpResultHandle>();
  private chars = 0;
  readonly saved = new Map<string, number>();
  readonly autoSaved = new Set<string>();

  add(handle: McpResultHandle): string {
    const resultId = `mcpres_${crypto.randomUUID()}`;
    this.entries.set(resultId, handle);
    this.chars += handle.text.length;
    for (const [id, held] of this.entries) {
      if (this.entries.size <= MCP_RESULT_HANDLES && this.chars <= MCP_HANDLE_TEXT_CHARS) break;
      this.entries.delete(id);
      this.chars -= held.text.length;
    }
    return resultId;
  }

  get(resultId: string): McpResultHandle | undefined {
    return this.entries.get(resultId);
  }
}
