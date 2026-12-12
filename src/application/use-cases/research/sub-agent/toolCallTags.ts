import { CATALOGUE_TOOL_NAMES } from "@core/agent";

const CALL_TAG =
  /<(\/?)\|?[ \t]*(\/?)(?:antml:)?(tool_[a-z_]{1,64}|function_calls?|invoke)(?![a-z0-9_])([^<>\n]{0,512})(>?)|\binvoke[ \t]+name[ \t]*=/giu;
const GENERIC_TAGS: ReadonlySet<string> = new Set([
  "tool_call",
  "tool_calls",
  "function_call",
  "function_calls",
  "invoke",
]);
const SENTENCE_GOES_ON =
  /^(?:[ \t]+\p{L}+(?![\p{L}\p{N}_({=]|[.:]\p{L})|[ \t]*[.,;!?)\]'"»(—–，。；：！？、（）]|\p{Script=Han})/u;
const BARE_LINE_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]*)?$/u;
const BLANK_LINE = /\n[ \t\r]*\n/gu;
const MAX_LINE_PREFIX = 64;

interface CallTag {
  start: number;
  end: number;
  name: string;
  closing: boolean;
  generic: boolean;
  closedAt?: number;
}

/** Finds the tool-call tags of a text and pairs each opening tag with its closing one. */
function callTags(text: string): CallTag[] {
  const tags: CallTag[] = [];
  for (const match of text.matchAll(CALL_TAG)) {
    const [whole, slash, innerSlash, rawName, attributes = "", bracket] = match;
    const name = rawName?.toLowerCase() ?? "invoke";
    const generic = GENERIC_TAGS.has(name);
    if (!generic && !CATALOGUE_TOOL_NAMES.has(name.slice("tool_".length))) continue;
    const pipeClosed = bracket === ">" && attributes.endsWith("|") && !whole.startsWith("<|");
    tags.push({
      start: match.index,
      end: match.index + whole.length,
      name,
      generic,
      closing: Boolean(slash) || Boolean(innerSlash) || pipeClosed,
    });
  }
  const closings = new Map<string, number>();
  for (let index = tags.length - 1; index >= 0; index -= 1) {
    const tag = tags[index];
    if (tag.closing) closings.set(tag.name, tag.end);
    else {
      tag.closedAt = closings.get(tag.name);
      closings.delete(tag.name);
    }
  }
  return tags;
}

/**
 * Locates tags a sentence merely names: unclosed, after other words on their line and followed by
 * more of the sentence. Such a tag is prose, not a call.
 */
export function mentionedToolTags(text: string): Array<{ start: number; end: number }> {
  return callTags(text).filter(
    (tag) =>
      !tag.closing &&
      tag.closedAt === undefined &&
      followsWords(text, tag.start) &&
      SENTENCE_GOES_ON.test(text.slice(tag.end, tag.end + MAX_LINE_PREFIX)),
  );
}

/**
 * Cuts the blocks of generic tool-call tags: up to the closing tag, or up to the next blank line
 * when the call is never closed. A closing tag left right after a cut goes with it.
 */
export function cutToolTagBlocks(text: string): { text: string; cut: boolean } {
  const spans: Array<[number, number]> = [];
  let copied = 0;
  for (const tag of callTags(text)) {
    if (!tag.generic || tag.start < copied) continue;
    if (tag.closing) {
      const adjacent = spans.length > 0 && tag.start - copied <= MAX_LINE_PREFIX;
      if (!adjacent || text.slice(copied, tag.start).trim() !== "") continue;
      copied = tag.end;
    } else {
      copied = tag.closedAt ?? blankLineAfter(text, tag.end);
    }
    spans.push([tag.start, copied]);
  }
  return spans.length === 0 ? { text, cut: false } : { text: without(text, spans), cut: true };
}

function followsWords(text: string, index: number): boolean {
  const behind = text.slice(Math.max(0, index - MAX_LINE_PREFIX - 1), index);
  const lineBreak = behind.lastIndexOf("\n");
  if (lineBreak === -1 && index > MAX_LINE_PREFIX) return true;
  return !BARE_LINE_PREFIX.test(behind.slice(lineBreak + 1));
}

function blankLineAfter(text: string, index: number): number {
  BLANK_LINE.lastIndex = index;
  return BLANK_LINE.exec(text)?.index ?? text.length;
}

/** Removes the spans and rejoins the remaining text with the widest break that stood between it. */
function without(text: string, spans: ReadonlyArray<[number, number]>): string {
  let result = "";
  let gap = "";
  for (let index = 0; index <= spans.length; index += 1) {
    const segment = text.slice(spans[index - 1]?.[1] ?? 0, spans[index]?.[0] ?? text.length);
    const start = index === 0 ? 0 : segment.length - segment.trimStart().length;
    const end = index === spans.length ? segment.length : segment.trimEnd().length;
    if (end <= start) {
      gap += segment;
      continue;
    }
    gap += segment.slice(0, start);
    if (result) result += separator(gap);
    result += segment.slice(start, end);
    gap = segment.slice(end);
  }
  return result;
}

function separator(gap: string): string {
  const breaks = gap.split("\n").length - 1;
  if (breaks > 1) return "\n\n";
  if (breaks === 1) return "\n";
  return gap ? " " : "";
}
