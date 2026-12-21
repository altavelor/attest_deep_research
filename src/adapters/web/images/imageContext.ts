const MAX_CONTEXT_CHARS = 160;
const MAX_CONTEXT_SCAN_CHARS = 4000;
const HEADING = /^#{1,6}\s/;
const IMAGE_MARK = /\[image: [^\]]*\]/g;

function nearest(paragraphs: readonly string[]): string | undefined {
  for (const paragraph of paragraphs) {
    const text = paragraph.replace(IMAGE_MARK, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    return HEADING.test(text) ? undefined : text;
  }
  return undefined;
}

/**
 * Takes the nearest non-empty paragraph on each side of a position, at most 160 characters each.
 * Image marks are left out. A heading ends the scan on its side, so text of another section is never used.
 */
export function contextAround(text: string, at: number): { before?: string; after?: string } {
  const head = text.slice(Math.max(0, at - MAX_CONTEXT_SCAN_CHARS), at);
  const tail = text.slice(at, at + MAX_CONTEXT_SCAN_CHARS);
  const before = nearest(head.split(/\n[^\S\n]*\n/).reverse());
  const after = nearest(tail.split(/\n[^\S\n]*\n/));
  return {
    ...(before ? { before: before.slice(-MAX_CONTEXT_CHARS) } : {}),
    ...(after ? { after: after.slice(0, MAX_CONTEXT_CHARS) } : {}),
  };
}
