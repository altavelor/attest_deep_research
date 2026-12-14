const FENCE = "```";

/**
 * Reads the quotes of an extractor reply that should be a JSON array of strings, with or without a
 * code fence. When the reply was cut at the output limit, the strings that closed before the cut are kept.
 */
export function parseQuoteReply(reply: string, cut: boolean): string[] {
  const body = unfenced(reply.trim(), cut);
  try {
    const parsed: unknown = JSON.parse(body);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return cut ? closedStrings(body) : [];
  }
}

function unfenced(reply: string, cut: boolean): string {
  if (!reply.startsWith(FENCE)) return reply;
  const closed = reply.length >= 2 * FENCE.length && reply.endsWith(FENCE);
  if (!closed && !cut) return reply;
  const inner = reply.slice(FENCE.length, closed ? reply.length - FENCE.length : reply.length);
  const lineEnd = inner.indexOf("\n");
  const tagged = lineEnd >= 0 && /^[a-z]*$/iu.test(inner.slice(0, lineEnd).trim());
  return (tagged ? inner.slice(lineEnd + 1) : inner).trim();
}

function closedStrings(body: string): string[] {
  if (!body.startsWith("[")) return [];
  const strings: string[] = [];
  let position = 1;
  while (position < body.length) {
    const char = body[position]!;
    if (char === '"') {
      const end = stringEnd(body, position);
      if (end < 0) break;
      const item = parseString(body.slice(position, end + 1));
      if (item !== null) strings.push(item);
      position = end + 1;
    } else if (char === "[" || char === "{") {
      break;
    } else {
      position += 1;
    }
  }
  return strings;
}

function stringEnd(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") index += 1;
    else if (char === '"') return index;
  }
  return -1;
}

function parseString(literal: string): string | null {
  try {
    const parsed: unknown = JSON.parse(literal);
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}
