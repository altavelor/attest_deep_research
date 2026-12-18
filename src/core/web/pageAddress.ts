/** Tells the address of a stored page, a web page or the text an MCP server supplied, apart from a vault path. */
export function isPageAddress(value: string): boolean {
  return /^(?:https?|mcp):\/\//i.test(value.trim());
}

/** Tells whether a cut at `position` would separate the two halves of a surrogate pair. */
export function splitsSurrogatePair(text: string, position: number): boolean {
  const high = text.charCodeAt(position - 1);
  const low = text.charCodeAt(position);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/** Widens a range of a text so that neither of its ends separates a surrogate pair. */
export function wholeCharRange(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } {
  return {
    start: splitsSurrogatePair(text, start) ? start - 1 : start,
    end: splitsSurrogatePair(text, end) ? end + 1 : end,
  };
}
