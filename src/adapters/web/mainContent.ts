import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, hasSelfClosingSlash, PageTagReader, VOID_TAG } from "./htmlText";
import {
  hasForgeableAnchor,
  ImageTagList,
  visibleLength,
  type PageImageTag,
} from "./images/imageAnchors";
import { OpenTags } from "./openTags";
import {
  CHROME_TAG,
  element,
  HARD_JUNK,
  LINK_CONTAINERS,
  readAttributes,
  type ElementSpan,
} from "./pageElements";
import { isPageTextBoundary, textWithTables, textWithoutTables } from "./pageText";

const CHROME_TEXT_SHARE = 0.3;
const MIN_LINK_COUNT = 5;
const MIN_LINK_TEXT_SHARE = 2 / 3;
const MAIN_TEXT_SHARE = 0.6;
const MIN_CLEAN_TEXT_LENGTH = 200;

const MAX_SELECT_OPTIONS = 40;

const CONTENT_SCAN = new RegExp(
  `<!--|<(?:${[...HARD_JUNK, ...CHROME_TAG, "script", "style", "table", "main", "article", "a"].join("|")})(?![\\w-])` +
    String.raw`|[\s/](?:class|id|role|hidden|aria-hidden|style)(?=[\s=/>])`,
  "i",
);
interface SkippedMarkup {
  start: number;
  end: number;
  replacement: string;
}

type PageMarkup = ElementSpan | SkippedMarkup;

function couldHaveLinkDirectory(html: string): boolean {
  const anchors = /<a(?![\w-])/gi;
  for (let count = 0; count < MIN_LINK_COUNT; count += 1) {
    if (!anchors.exec(html)) return false;
  }
  return true;
}

/** Collects text and ranges for containers that can affect cleanup. */
function scanElements(html: string) {
  const root = element("", 0, html.length);
  let current = root;
  let hardJunk = false;
  let landmarksOrChrome = false;
  let links = 0;
  const nodes: PageMarkup[] = [];
  const open = new OpenTags<ElementSpan>();
  const scoreLinks = couldHaveLinkDirectory(html);
  const reader = new PageTagReader(html);
  const close = (node: ElementSpan, end: number) => {
    node.end = end;
    current = node.parent!;
    if (node.dropped !== "hard") current.allText += node.ownText + node.allText;
  };
  const closeFromTag = (node: ElementSpan, matched: boolean) =>
    close(node, matched ? reader.end : reader.start);
  const skip = (start: number, end: number, replacement: string) => {
    hardJunk = true;
    nodes.push({ start, end, replacement });
  };
  const addText = (from: number, to: number) => {
    if (from === to || current.dropped === "hard") return;
    current.ownText += normalizeInlineWhitespace(decodeHtmlEntities(html.slice(from, to))).length;
  };

  let cursor = 0;
  let previousNeutral = "";
  let duplicate: SkippedMarkup | undefined;
  const separateOpenings = () => {
    previousNeutral = "";
    duplicate = undefined;
  };
  const openUntracked = (name: string, start: number, end: number, bare: boolean) => {
    if (name === "option" && current.name === "select") current.options += 1;
    if (bare && !current.insideTable && previousNeutral === name) {
      if (duplicate) duplicate.end = end;
      else {
        duplicate = { start, end, replacement: "" };
        nodes.push(duplicate);
        hardJunk = true;
      }
    } else {
      separateOpenings();
      if (bare && !current.insideTable) previousNeutral = name;
    }
    open.add(name);
  };

  while (reader.next()) {
    const { start, end, name, closing, unseen, hasAttributes } = reader;
    if (cursor !== start) {
      separateOpenings();
      addText(cursor, start);
    }
    cursor = end;
    if (unseen) {
      separateOpenings();
      if (current.dropped !== "hard") skip(start, end, " ");
      continue;
    }
    if (duplicate && !closing && !hasAttributes && name === previousNeutral) {
      duplicate.end = end;
      open.add(name);
      continue;
    }
    if (!name || VOID_TAG.has(name)) {
      separateOpenings();
      continue;
    }
    if (closing) {
      if (open.close(name, closeFromTag)) {
        separateOpenings();
      } else if (current.dropped !== "hard" && (current.insideTable || isPageTextBoundary(name))) {
        separateOpenings();
        skip(start, end, "");
      }
      continue;
    }
    if (name === "svg" && hasSelfClosingSlash(html.slice(start, end))) {
      separateOpenings();
      if (current.dropped !== "hard") skip(start, end, " ");
      continue;
    }
    if (
      current.dropped !== "hard" &&
      (hasAttributes ||
        HARD_JUNK.has(name) ||
        CHROME_TAG.has(name) ||
        name === "main" ||
        name === "article" ||
        name === "table" ||
        (scoreLinks && LINK_CONTAINERS.has(name)))
    ) {
      const node = element(name, start, end, current);
      node.insideTable ||= node.hasTable;
      if (hasAttributes) readAttributes(node, html.slice(start, end));
      if (
        node.dropped === "hard" ||
        node.main ||
        node.chrome ||
        node.hasTable ||
        node.comment ||
        name === "select" ||
        (scoreLinks && (node.link || LINK_CONTAINERS.has(name)))
      ) {
        separateOpenings();
        hardJunk ||= node.dropped === "hard";
        landmarksOrChrome ||= node.main || node.chrome;
        if (node.link) links += 1;
        nodes.push(node);
        current = node;
        open.add(name, node);
        continue;
      }
    }
    openUntracked(name, start, end, !hasAttributes);
  }
  addText(cursor, html.length);
  open.finish((node) => close(node, html.length));
  return { root, nodes, hardJunk, useHeuristics: landmarksOrChrome || links >= MIN_LINK_COUNT };
}

/** Scores only text and links still present after removing descendants. */
function markJunk(root: ElementSpan, nodes: PageMarkup[]): void {
  const pageText = root.ownText + root.allText;
  root.remainingText = root.ownText;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (!("name" in node) || node.dropped === "hard") continue;
    if (node.options > MAX_SELECT_OPTIONS) {
      node.dropped = "chrome";
      continue;
    }
    if (node.chrome && node.ownText + node.allText <= pageText * CHROME_TEXT_SHARE) {
      node.dropped = "chrome";
      continue;
    }

    node.remainingText += node.ownText;
    if (node.link) {
      node.links += 1;
      node.linkText = node.remainingText - node.tableText;
    }
    const parent = node.parent!;
    if (node.name === "table") node.tableText = node.remainingText;
    const linkFarm =
      !node.insideTable &&
      LINK_CONTAINERS.has(node.name) &&
      node.links >= MIN_LINK_COUNT &&
      node.linkText >= (node.remainingText - node.tableText) * MIN_LINK_TEXT_SHARE;

    if (linkFarm) node.dropped = "links";
    if (!linkFarm && node.name !== "table") {
      parent.links += node.links;
      parent.linkText += node.linkText;
    }
    parent.remainingText += linkFarm ? node.tableText : node.remainingText;
    parent.tableText += node.tableText;
    parent.hasTable ||= node.hasTable;
  }
}

/** Picks the landmark holding most of the text, leaving a minor comment section out of the count. */
function findMain(root: ElementSpan, nodes: PageMarkup[]): ElementSpan | undefined {
  const landmarks: ElementSpan[] = [];
  const minorText = (root.ownText + root.allText) * CHROME_TEXT_SHARE;
  let commentText = 0;
  let removedThrough = 0;
  let commentThrough = 0;
  for (const node of nodes) {
    if (!("name" in node) || node.start < removedThrough) continue;
    if (node.dropped) {
      removedThrough = node.end;
      continue;
    }
    if (node.main) landmarks.push(node);
    if (
      node.comment &&
      !node.insideMain &&
      node.start >= commentThrough &&
      node.ownText + node.allText <= minorText
    ) {
      commentText += node.remainingText;
      commentThrough = node.end;
    }
  }
  if (commentText > minorText) commentText = 0;
  const required = (root.remainingText - commentText) * MAIN_TEXT_SHARE;
  let main: ElementSpan | undefined;
  for (const node of landmarks) {
    if (node.remainingText > (main?.remainingText ?? 0) && node.remainingText >= required) {
      main = node;
    }
  }
  return main;
}

/** Copies retained ranges, including tables nested inside a removed link directory. */
function projectHtml(
  html: string,
  nodes: PageMarkup[],
  fallback: boolean,
  main?: ElementSpan,
): string {
  const end = main?.end ?? html.length;
  const pieces: string[] = [];
  let cursor = main?.start ?? 0;
  let linksEnd = 0;
  let tableEnd = 0;
  let junkEnd = 0;
  const finishTable = () => {
    pieces.push(html.slice(cursor, tableEnd), " ");
    cursor = linksEnd;
    tableEnd = 0;
  };
  for (const node of nodes) {
    if (node.start >= end) break;
    if (tableEnd && node.start >= tableEnd) finishTable();
    const drop = "name" in node ? node.dropped : "hard";
    if (node.start < linksEnd && !tableEnd) {
      if (node.start < junkEnd || !("name" in node)) continue;
      if (drop === "hard" || drop === "chrome") {
        junkEnd = node.end;
      } else if (node.name === "table") {
        cursor = node.start;
        tableEnd = node.end;
      }
      continue;
    }
    if (node.start < cursor || !drop || (fallback && drop !== "hard")) continue;
    const replacement = "name" in node ? " " : node.replacement;
    pieces.push(html.slice(cursor, node.start), replacement);
    cursor = node.end;
    if (drop === "links" && "name" in node && node.hasTable) linksEnd = node.end;
  }
  if (tableEnd) finishTable();
  pieces.push(html.slice(cursor, end));
  return pieces.join("");
}

export interface ReadableMain {
  text: string;
  tags: PageImageTag[];
}

function rendered(
  render: (sink: ImageTagList | undefined) => string,
  anchored: boolean,
): ReadableMain {
  const sink = anchored ? new ImageTagList() : undefined;
  return { text: render(sink), tags: sink?.tags ?? [] };
}

function visibleChars({ text, tags }: ReadableMain): number {
  return tags.length ? visibleLength(text) : text.length;
}

/**
 * Renders the main content with an anchor in the text for each visible image, listed in `tags`. A
 * page that already holds an anchor character is rendered without anchors, so its text is untouched.
 */
export function readableMainContent(html: string): ReadableMain {
  const anchored = !hasForgeableAnchor(html);
  if (!CONTENT_SCAN.test(html)) {
    return rendered((sink) => textWithoutTables(html, sink), anchored);
  }
  const { root, nodes, hardJunk, useHeuristics } = scanElements(html);
  if (!useHeuristics) {
    return rendered(
      (sink) => textWithTables(hardJunk ? projectHtml(html, nodes, true) : html, sink),
      anchored,
    );
  }
  markJunk(root, nodes);
  const main = findMain(root, nodes);
  const first = rendered(
    (sink) => textWithTables(projectHtml(html, nodes, false, main), sink),
    anchored,
  );
  if (
    visibleChars(first) >= MIN_CLEAN_TEXT_LENGTH ||
    (!main &&
      !nodes.some(
        (node) => "name" in node && (node.dropped === "chrome" || node.dropped === "links"),
      ))
  ) {
    return first;
  }
  const fallback = rendered(
    (sink) => textWithTables(projectHtml(html, nodes, true), sink),
    anchored,
  );
  return visibleChars(fallback) > visibleChars(first) ? fallback : first;
}

export { cleanMarkdown } from "./markdownContent";
