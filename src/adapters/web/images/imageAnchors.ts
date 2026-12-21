import { MAX_PAGE_IMAGE_TAGS } from "@core/media";
import { normalizeInlineWhitespace } from "@shared";

const START = "\uE000";
const END = "\uE001";
const FORGEABLE = /[\uE000\uE001]|&#(?:[xX]0*[eE]00[01]|0*5734[45])(?![\dA-Za-z])/;
const ANCHOR = /\uE000(\d*)(?:\uE001|$)/g;

export interface PageImageTag {
  src?: string;
  srcset?: string;
  alt?: string;
  title?: string;
  ariaLabel?: string;
  width?: number;
  height?: number;
}

export interface ImageTagSink {
  add(tag: PageImageTag): number;
}

/** Collects the image tags of one render, refusing tags past the scanning limit with -1. */
export class ImageTagList implements ImageTagSink {
  readonly tags: PageImageTag[] = [];

  add(tag: PageImageTag): number {
    if (this.tags.length >= MAX_PAGE_IMAGE_TAGS) return -1;
    return this.tags.push(tag) - 1;
  }
}

/** Tells whether a page already holds an anchor character, written out or as a numeric reference. */
export function hasForgeableAnchor(html: string): boolean {
  return FORGEABLE.test(html);
}

export function anchorFor(index: number): string {
  return `${START}${index}${END}`;
}

/**
 * Removes every image anchor and reports where each stood in the text without anchors. A cut-off
 * anchor, whose end marker or digits are missing, is dropped without a report.
 */
export function stripImageAnchors(text: string): {
  text: string;
  anchors: Array<{ index: number; offset: number }>;
} {
  if (!text.includes(START)) return { text, anchors: [] };
  const anchors: Array<{ index: number; offset: number }> = [];
  const pieces: string[] = [];
  let cursor = 0;
  let length = 0;
  for (const match of text.matchAll(ANCHOR)) {
    const piece = text.slice(cursor, match.index);
    pieces.push(piece);
    length += piece.length;
    cursor = match.index + match[0].length;
    if (match[1] && match[0].endsWith(END)) {
      anchors.push({ index: Number(match[1]), offset: length });
    }
  }
  pieces.push(text.slice(cursor));
  return { text: pieces.join(""), anchors };
}

/** Counts the characters a text has once its anchors are removed. */
export function visibleLength(text: string): number {
  return text.includes(START) ? stripImageAnchors(text).text.length : text.length;
}

function mappedOffsets(text: string, offsets: readonly number[]): number[] {
  const mapped: number[] = [];
  let read = text.length - text.trimStart().length;
  let written = 0;
  for (const offset of offsets) {
    for (; read < offset; read += 1) {
      const space = /\s/.test(text[read]);
      if (!space || read === 0 || !/\s/.test(text[read - 1])) written += 1;
    }
    mapped.push(written);
  }
  return mapped;
}

/**
 * Collapses whitespace as `normalizeInlineWhitespace` does while keeping the anchors at the same
 * places in the text. When only anchors remain, `text` holds them alone and `visible` is false.
 */
export function normalizeWithAnchors(raw: string): { text: string; visible: boolean } {
  if (!raw.includes(START)) {
    const text = normalizeInlineWhitespace(raw);
    return { text, visible: text.length > 0 };
  }
  const { text, anchors } = stripImageAnchors(raw);
  const normalized = normalizeInlineWhitespace(text);
  const offsets = mappedOffsets(
    text,
    anchors.map((anchor) => anchor.offset),
  );
  const pieces: string[] = [];
  let cursor = 0;
  anchors.forEach((anchor, position) => {
    const at = Math.min(offsets[position], normalized.length);
    pieces.push(normalized.slice(cursor, at), anchorFor(anchor.index));
    cursor = at;
  });
  pieces.push(normalized.slice(cursor));
  return { text: pieces.join(""), visible: normalized.length > 0 };
}
