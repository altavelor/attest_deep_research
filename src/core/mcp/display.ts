export const MCP_DISPLAY_VALUE_CHARS = 2_000;
export const MCP_DISPLAY_NODE_BUDGET = 2_000;
export const MCP_DISPLAY_DEPTH = 32;

const HIDDEN_CHARS =
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const HIDDEN_NEWLINE = /\n/g;

function escapeChar(char: string): string {
  return `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Replaces control, bidi and invisible format characters of untrusted MCP text with visible `\uXXXX` escapes; newlines stay only when kept explicitly. */
export function revealMcpHiddenChars(text: string, keepNewlines = false): string {
  const revealed = text.replace(HIDDEN_CHARS, escapeChar);
  return keepNewlines ? revealed : revealed.replace(HIDDEN_NEWLINE, escapeChar);
}

/**
 * Copies an untrusted JSON-like value within a node budget, depth limit and per-string
 * length so that serializing it stays cheap; the optional mask rewrites strings and
 * keys before anything is cut. Reports whether anything was cut or two keys masked alike, so the
 * caller can tell the user that part of the value is not shown.
 */
export function boundMcpValue(
  value: unknown,
  mask: (text: string) => string = (text) => text,
): { value: unknown; clipped: boolean } {
  let nodes = 0;
  let clipped = false;
  const visit = (current: unknown, depth: number): unknown => {
    nodes += 1;
    if (typeof current === "string") {
      const text = mask(current);
      if (text.length <= MCP_DISPLAY_VALUE_CHARS) return text;
      clipped = true;
      return `${text.slice(0, MCP_DISPLAY_VALUE_CHARS)}…`;
    }
    if (current === null || typeof current !== "object") return current;
    if (depth >= MCP_DISPLAY_DEPTH) {
      clipped = true;
      return "…";
    }
    const entries = Array.isArray(current) ? current.entries() : Object.entries(current);
    const copy: [string | number, unknown][] = [];
    const keys = new Set<string | number>();
    const maskKey = (key: string | number) => (typeof key === "string" ? mask(key) : key);
    for (const [key, child] of entries) {
      if (nodes >= MCP_DISPLAY_NODE_BUDGET) {
        clipped = true;
        break;
      }
      const masked = maskKey(key);
      if (keys.has(masked)) clipped = true;
      keys.add(masked);
      copy.push([masked, visit(child, depth + 1)]);
    }
    return Array.isArray(current) ? copy.map(([, child]) => child) : Object.fromEntries(copy);
  };
  return { value: visit(value, 0), clipped };
}
