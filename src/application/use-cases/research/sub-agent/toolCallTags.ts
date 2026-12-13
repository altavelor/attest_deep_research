import { CATALOGUE_TOOL_NAMES } from "@core/agent";

const CALL_TAG =
  /<(\/?)(?:[|｜]{1,4}(?:[ \t]*DSML[ \t]*[|｜]{1,4})?)?[ \t]*(\/?)(?:[a-z][a-z0-9_-]{0,31}:)?(tool_[a-z_]{1,64}|function_calls?|invoke)(?![a-z0-9_])([^<>\n]{0,512})(>?)|\binvoke[ \t]+name[ \t]*=[ \t]*["']/giu;
const GENERIC_TAGS: ReadonlySet<string> = new Set([
  "tool_call",
  "tool_calls",
  "function_call",
  "function_calls",
  "invoke",
]);
const NAME_ATTRIBUTE = /(?:^|[ \t])name[ \t]*=/iu;
const CALL_BODY = /\s*(?:[{<]|call:)/iuy;
const LISTED = /\s*[,.;)、。，；）]/uy;
const AFTER_PUNCTUATION = /[.!?,:;…。！？，：；、][ \t]*$/u;
const BARE_LINE_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]*)?$/u;
const BLANK_LINE = /\n[ \t\r]*\n/gu;
const MAX_LINE_PREFIX = 64;

export interface TextSpan {
  start: number;
  end: number;
}

export interface CallTag extends TextSpan {
  name: string;
  generic: boolean;
  closing: boolean;
  callShaped: boolean;
  continuesSentence: boolean;
  closer?: CallTag;
}

/**
 * Finds the tool-call tags of a text and pairs each opening tag with its closing one. A tag is
 * call-shaped when a call body or a `name` attribute goes with it, or when it stands where a call is
 * written rather than where a sentence names it.
 */
export function callTags(text: string): CallTag[] {
  const tags: CallTag[] = [];
  const unpaired = new Map<string, CallTag>();
  for (const match of text.matchAll(CALL_TAG)) {
    const tag = callTag(text, match);
    if (!tag) continue;
    tags.push(tag);
    const opener = unpaired.get(tag.name);
    if (opener && tag.closing && !opener.generic && hugs(text, opener, tag)) {
      opener.callShaped = true;
    }
    if (opener?.callShaped && !tag.callShaped && ")}".includes(text[tag.start - 1])) {
      tag.closing = true;
    }
    if (!tag.closing) unpaired.set(tag.name, tag);
    else if (opener) {
      opener.closer = tag;
      unpaired.delete(tag.name);
    }
  }
  return tags;
}

/**
 * Spans of the call-shaped generic tags: up to the closing tag, or up to the next blank line when
 * the call is never closed. A closing tag left right after a block goes with it.
 */
export function callBlockSpans(text: string, tags: readonly CallTag[]): TextSpan[] {
  const spans: TextSpan[] = [];
  let copied = 0;
  for (const tag of tags) {
    if (!tag.generic || tag.start < copied) continue;
    if (tag.closing) {
      const adjacent = spans.length > 0 && tag.start - copied <= MAX_LINE_PREFIX;
      if (!adjacent || text.slice(copied, tag.start).trim() !== "") continue;
      copied = tag.end;
    } else {
      if (!tag.callShaped) continue;
      copied = tag.closer?.end ?? blankLineAfter(text, tag.end);
    }
    spans.push({ start: tag.start, end: copied });
  }
  return spans;
}

/** Removes the spans and rejoins the remaining text with the widest break that stood between it. */
export function withoutSpans(text: string, spans: readonly TextSpan[]): string {
  if (spans.length === 0) return text;
  const merged = mergedSpans(spans);
  let result = "";
  let gap = "";
  for (let index = 0; index <= merged.length; index += 1) {
    const segment = text.slice(merged[index - 1]?.end ?? 0, merged[index]?.start ?? text.length);
    const start = index === 0 ? 0 : segment.length - segment.trimStart().length;
    const end = index === merged.length ? segment.length : segment.trimEnd().length;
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

function callTag(text: string, match: RegExpMatchArray): CallTag | undefined {
  const [whole, slash, innerSlash, rawName, attributes = "", bracket = ""] = match;
  const name = rawName?.toLowerCase() ?? "invoke";
  const generic = GENERIC_TAGS.has(name);
  if (!generic && !CATALOGUE_TOOL_NAMES.has(name.slice("tool_".length))) return undefined;
  const start = match.index ?? 0;
  const end = start + whole.length;
  const pipeClosed = bracket === ">" && /[|｜]$/u.test(attributes) && !/^<[|｜]/u.test(whole);
  const closing = Boolean(slash) || Boolean(innerSlash) || pipeClosed;

  const behind = text.slice(Math.max(0, start - MAX_LINE_PREFIX - 1), start);
  const lineBreak = behind.lastIndexOf("\n");
  const wholeLine = lineBreak !== -1 || start <= MAX_LINE_PREFIX;
  const prefix = behind.slice(lineBreak + 1);
  const bare = wholeLine && BARE_LINE_PREFIX.test(prefix);
  const afterPunctuation = !bare && AFTER_PUNCTUATION.test(prefix);
  const startsLine = wholeLine && prefix.trim() === "";

  CALL_BODY.lastIndex = bracket ? end : end - attributes.length;
  LISTED.lastIndex = end;
  const bareInvoke = rawName === undefined;
  const callShaped = bareInvoke
    ? startsLine
    : !closing &&
      (NAME_ATTRIBUTE.test(attributes) ||
        CALL_BODY.test(text) ||
        (!generic && (startsLine || (afterPunctuation && !LISTED.test(text)))));
  const continuesSentence = !bare && !afterPunctuation;
  return { start, end, name, generic, closing, callShaped, continuesSentence };
}

/** Tells whether a pair of tags encloses a value written against both, as a call does. */
function hugs(text: string, opener: CallTag, closer: CallTag): boolean {
  const first = text.charAt(opener.end);
  const last = text.charAt(closer.start - 1);
  return closer.start > opener.end && first.trim() !== "" && last.trim() !== "";
}

function blankLineAfter(text: string, index: number): number {
  BLANK_LINE.lastIndex = index;
  return BLANK_LINE.exec(text)?.index ?? text.length;
}

function mergedSpans(spans: readonly TextSpan[]): TextSpan[] {
  const merged: TextSpan[] = [];
  for (const { start, end } of [...spans].sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1);
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

function separator(gap: string): string {
  const breaks = gap.split("\n").length - 1;
  if (breaks > 1) return "\n\n";
  if (breaks === 1) return "\n";
  return gap ? " " : "";
}
