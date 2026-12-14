import {
  PAGE_HEAD_CHARS,
  PAGE_OUTLINE_ENTRIES,
  pageOutline,
  type PageOutlineEntry,
} from "@core/web";

/**
 * Builds the head, outline and hint of a page too large to return whole, shortened until their
 * serialized size fits the room left for the page.
 */
export function compactView(
  text: string,
  room: number,
  hint: string,
): { head: string; outline: PageOutlineEntry[]; hint: string } {
  const hintChars = hint.length + 40;
  const head = text.slice(0, Math.min(PAGE_HEAD_CHARS, Math.max(0, Math.floor(room / 3))));
  const outline = pageOutline(text, PAGE_OUTLINE_ENTRIES);
  while (outline.length > 0 && JSON.stringify(outline).length + head.length + hintChars > room) {
    outline.pop();
  }
  return { head, outline, hint };
}

/** Returns the outline entries whose serialized size fits the room next to the hint. */
export function fittedOutline(text: string, room: number, hint: string): PageOutlineEntry[] {
  const outline = pageOutline(text, PAGE_OUTLINE_ENTRIES);
  while (outline.length > 0 && JSON.stringify({ outline, hint }).length > room) outline.pop();
  return outline;
}
