import { tailOpacity } from "@core/chat/answerReveal";
import { isVerbatim } from "./verbatimRegion";

const TAIL_CHAR_CLASS = "attest-chat__tail-char";
const SKIPPED_ANCESTORS = `code, pre, button, .${TAIL_CHAR_CLASS}, .attest-chat__answer-artifact-slot`;

export interface TailFadeOptions {
  tail: number;
  offset: number;
}

/**
 * Wraps the newest visible characters of a rendered answer in spans whose opacity grows with the
 * distance from the end, so the front of a streamed answer fades in. Only text nodes are split, so
 * the text content is unchanged; code, buttons, verbatim regions and artifact slots are left alone.
 */
export function applyTailFade(root: HTMLElement, options: TailFadeOptions): void {
  let budget = Math.ceil(options.tail - options.offset);
  let distance = 0;
  const nodes = fadeableTextNodes(root);
  for (let index = nodes.length - 1; index >= 0 && budget > 0; index -= 1) {
    const chars = Array.from(nodes[index].data);
    const wrapped = Math.min(chars.length, budget);
    wrapTail(nodes[index], chars, wrapped, distance, options);
    budget -= wrapped;
    distance += wrapped;
  }
}

function fadeableTextNodes(root: HTMLElement): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const parent = text.parentElement;
    if (text.data.trim().length === 0 || !parent) continue;
    if (parent.closest(SKIPPED_ANCESTORS) || isVerbatim(parent)) continue;
    nodes.push(text);
  }
  return nodes;
}

function wrapTail(
  node: Text,
  chars: string[],
  wrapped: number,
  distanceAfter: number,
  options: TailFadeOptions,
): void {
  const doc = node.ownerDocument;
  const keep = chars.length - wrapped;
  const parts: Node[] = [];
  if (keep > 0) parts.push(doc.createTextNode(chars.slice(0, keep).join("")));
  chars.slice(keep).forEach((char, position) => {
    const span = doc.createElement("span");
    span.className = TAIL_CHAR_CLASS;
    const distance = distanceAfter + (wrapped - 1 - position);
    const opacity = tailOpacity(distance + options.offset, options.tail);
    span.setCssProps({ opacity: opacity.toFixed(2) });
    span.textContent = char;
    parts.push(span);
  });
  node.replaceWith(...parts);
}
