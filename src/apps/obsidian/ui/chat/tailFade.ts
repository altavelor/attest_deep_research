import { tailOpacity } from "@core/chat/answerReveal";
import { isVerbatim } from "./verbatimRegion";

const TAIL_CHAR_CLASS = "attest-chat__tail-char";
const SKIPPED_ANCESTORS = [
  "code",
  "pre",
  "button",
  "input",
  "textarea",
  `.${TAIL_CHAR_CLASS}`,
  ".attest-chat__answer-artifact-slot",
  ".attest-artifacts",
  ".attest-research-card",
].join(", ");

export interface TailFadeOptions {
  tail: number;
  offset: number;
}

interface TextRun {
  node: Text;
  fadeable: boolean;
}

/**
 * Wraps the newest visible characters of a rendered answer in spans whose opacity grows with the
 * distance from the end, so the front of a streamed answer fades in. Only text nodes are split, so
 * the text content is unchanged; code, buttons, cards, verbatim regions and artifact slots are
 * never wrapped but still count as distance, so the fade does not spill onto the text before them.
 */
export function applyTailFade(root: HTMLElement, options: TailFadeOptions): void {
  let budget = Math.ceil(options.tail - options.offset);
  let distance = 0;
  const runs = textRuns(root);
  for (let index = runs.length - 1; index >= 0 && budget > 0; index -= 1) {
    const chars = Array.from(runs[index].node.data);
    const covered = Math.min(chars.length, budget);
    if (runs[index].fadeable) wrapTail(runs[index].node, chars, covered, distance, options);
    budget -= chars.length;
    distance += chars.length;
  }
}

function textRuns(root: HTMLElement): TextRun[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const parent = text.parentElement;
    if (text.data.trim().length === 0 || !parent) continue;
    runs.push({ node: text, fadeable: !parent.closest(SKIPPED_ANCESTORS) && !isVerbatim(parent) });
  }
  return runs;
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
