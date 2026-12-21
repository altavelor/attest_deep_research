export const REVEAL_BASE_CPS = 80;
export const REVEAL_MAX_LAG_MS = 1500;
export const REVEAL_DRAIN_MS = 350;
export const TAIL_CHARS = 16;

const TAIL_FLOOR_OPACITY = 0.05;
const OPEN_BRACKET_REACH = 200;
const WORD_REACH = 24;

/** The speed at which a reveal that still has `remaining` characters to show ends within the drain time. */
export function drainSpeed(remaining: number): number {
  return (Math.max(0, remaining) * 1000) / REVEAL_DRAIN_MS;
}

/**
 * Moves the reveal front by the elapsed time at the base speed, or faster when the backlog would
 * take longer than the lag cap, or at the drain speed once the text is complete. The front may
 * run `TAIL_CHARS` past the text so the tail settles.
 */
export function nextRevealFront(front: number, total: number, dtMs: number, drainCps = 0): number {
  const rate = Math.max(REVEAL_BASE_CPS, (total - front) / (REVEAL_MAX_LAG_MS / 1000), drainCps);
  return Math.min(front + (rate * Math.max(0, dtMs)) / 1000, total + TAIL_CHARS);
}

/**
 * Picks the largest cut not beyond `count` that ends a word within a short reach, never inside the link or bracket
 * token that is still open there and never between the halves of a surrogate pair.
 */
export function revealBoundary(text: string, count: number): number {
  if (count >= text.length) return text.length;
  const at = Math.max(0, count);
  return wordBoundary(text, openBracketStart(text, at) ?? at);
}

/** Maps a character's distance from the newest one to its opacity: a smooth ramp from nearly clear to opaque. */
export function tailOpacity(distance: number, tail: number): number {
  const t = Math.min(1, Math.max(0, distance / tail));
  return TAIL_FLOOR_OPACITY + (1 - TAIL_FLOOR_OPACITY) * t * t * (3 - 2 * t);
}

function wordBoundary(text: string, count: number): number {
  for (let index = count; index > 0 && count - index <= WORD_REACH; index -= 1) {
    if (/\s/u.test(text[index - 1])) return index;
  }
  return isLowSurrogate(text, count) ? count - 1 : count;
}

function isLowSurrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return index > 0 && code >= 0xdc00 && code <= 0xdfff;
}

function openBracketStart(text: string, count: number): number | undefined {
  const start = text.lastIndexOf("[", count - 1);
  if (start === -1 || count - start > OPEN_BRACKET_REACH) return undefined;
  const closing = text.indexOf("]", start);
  const span = text.slice(start, count);
  if (span.includes("\n")) return undefined;
  if (closing === -1 || closing >= count) return start;
  if (text[closing + 1] !== "(") return undefined;
  const end = text.indexOf(")", closing);
  return end === -1 || end >= count ? start : undefined;
}
