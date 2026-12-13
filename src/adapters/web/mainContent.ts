import { normalizeInlineWhitespace } from "@shared";

import {
  decodeHtmlEntities,
  MARKUP,
  tagAttributes,
  tagOf,
  withoutCommentsAndCode,
} from "./htmlText";
import { textWithTables } from "./pageText";

const CHROME_TEXT_SHARE = 0.3;
const MIN_LINK_COUNT = 5;
const MIN_LINK_TEXT_SHARE = 2 / 3;
const MAIN_TEXT_SHARE = 0.6;
const MIN_CLEAN_TEXT_LENGTH = 200;
const MIN_LINK_ONLY_LINES = 3;

const HARD_JUNK = new Set(["noscript", "svg", "nav", "header", "footer", "aside"]);
const CHROME_TAG = new Set(["form", "button", "select", "iframe", "dialog", "template", "menu"]);
const CHROME_ROLES = new Set([
  "navigation",
  "banner",
  "contentinfo",
  "complementary",
  "dialog",
  "alertdialog",
  "search",
  "menu",
]);
const CHROME_NAMES = new Set([
  "cookie",
  "cookies",
  "consent",
  "banner",
  "sidebar",
  "share",
  "sharing",
  "social",
  "comment",
  "comments",
  "related",
  "recommended",
  "promo",
  "subscribe",
  "newsletter",
  "breadcrumb",
  "breadcrumbs",
  "pagination",
  "advert",
  "ads",
  "popup",
  "modal",
  "navbar",
]);
const LINK_CONTAINERS = new Set(["ul", "ol", "div"]);
const VOID_TAG = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const HIDDEN_STYLE = /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/i;

interface ElementSpan {
  name: string;
  start: number;
  end: number;
  parent?: ElementSpan;
  previousOpen?: ElementSpan;
  hardJunk: boolean;
  chrome: boolean;
  main: boolean;
  link: boolean;
  hasTable: boolean;
  ownText: number;
  allText: number;
  filteredText: number;
  remainingText: number;
  linkText: number;
  links: number;
  removed: boolean;
}

function element(name: string, start: number, end: number, parent?: ElementSpan): ElementSpan {
  return {
    name,
    start,
    end,
    parent,
    hardJunk: HARD_JUNK.has(name),
    chrome: CHROME_TAG.has(name),
    main: name === "main" || name === "article",
    link: false,
    hasTable: name === "table",
    ownText: 0,
    allText: 0,
    filteredText: 0,
    remainingText: 0,
    linkText: 0,
    links: 0,
    removed: false,
  };
}

function readAttributes(node: ElementSpan, token: string): void {
  for (const [key, raw] of tagAttributes(token)) {
    if (
      key !== "href" &&
      key !== "role" &&
      key !== "class" &&
      key !== "id" &&
      key !== "hidden" &&
      key !== "aria-hidden" &&
      key !== "style"
    )
      continue;
    const value = decodeHtmlEntities(raw).trim().toLowerCase();
    if (key === "href" && node.name === "a") {
      node.link = true;
    } else if (key === "role") {
      node.main ||= value === "main";
      node.chrome ||= CHROME_ROLES.has(value);
    } else if (key === "class" || key === "id") {
      node.chrome ||= value.split(/[\s_-]+/).some((part) => CHROME_NAMES.has(part));
    } else if (key === "hidden" || (key === "aria-hidden" && value === "true")) {
      node.chrome = true;
    } else if (key === "style") {
      node.chrome ||= HIDDEN_STYLE.test(value);
    }
  }
}

/** Collects element ranges and text lengths with an iterative stack and indexed open tags. */
function scanElements(html: string): { root: ElementSpan; nodes: ElementSpan[] } {
  const root = element("", 0, html.length);
  const stack = [root];
  const nodes: ElementSpan[] = [];
  const open = new Map<string, ElementSpan>();
  const close = (end: number) => {
    const node = stack.pop()!;
    node.end = end;
    if (node.previousOpen) open.set(node.name, node.previousOpen);
    else open.delete(node.name);
    if (!node.hardJunk) node.parent!.allText += node.ownText + node.allText;
  };
  const addText = (from: number, to: number) => {
    stack.at(-1)!.ownText += normalizeInlineWhitespace(
      decodeHtmlEntities(html.slice(from, to)),
    ).length;
  };

  let cursor = 0;
  for (const match of html.matchAll(MARKUP)) {
    const token = match[0];
    if (!token.endsWith(">")) continue;
    addText(cursor, match.index);
    cursor = match.index + token.length;
    const { closing, name } = tagOf(token);
    if (!name || VOID_TAG.has(name)) continue;
    if (closing) {
      const target = open.get(name);
      if (!target) {
        const orphan = element("", match.index, cursor);
        orphan.hardJunk = true;
        nodes.push(orphan);
        continue;
      }
      while (stack.at(-1) !== target) close(match.index);
      close(cursor);
    } else if (!token.endsWith("/>")) {
      const node = element(name, match.index, cursor, stack.at(-1));
      readAttributes(node, token);
      nodes.push(node);
      node.previousOpen = open.get(name);
      open.set(name, node);
      stack.push(node);
    } else if (HARD_JUNK.has(name)) {
      nodes.push(element(name, match.index, cursor));
    }
  }
  addText(cursor, html.length);
  while (stack.length > 1) close(html.length);
  return { root, nodes };
}

/** Scores links after chrome removal and accumulates the text still available to main landmarks. */
function markJunk(root: ElementSpan, nodes: ElementSpan[]): void {
  const pageText = root.ownText + root.allText;
  root.remainingText = root.ownText;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]!;
    if (node.hardJunk) continue;
    node.removed = node.chrome && node.ownText + node.allText <= pageText * CHROME_TEXT_SHARE;
    if (node.removed) continue;

    node.filteredText += node.ownText;
    node.remainingText += node.ownText;
    if (node.link) {
      node.links += 1;
      node.linkText = node.filteredText;
    }
    node.removed =
      LINK_CONTAINERS.has(node.name) &&
      !node.hasTable &&
      node.links >= MIN_LINK_COUNT &&
      node.linkText >= node.filteredText * MIN_LINK_TEXT_SHARE;

    const parent = node.parent!;
    parent.filteredText += node.filteredText;
    parent.linkText += node.linkText;
    parent.links += node.links;
    parent.hasTable ||= node.hasTable;
    if (!node.removed) parent.remainingText += node.remainingText;
  }
}

function findMain(root: ElementSpan, nodes: ElementSpan[]): ElementSpan | undefined {
  let main: ElementSpan | undefined;
  let removedThrough = 0;
  for (const node of nodes) {
    if (node.start < removedThrough) continue;
    if (node.hardJunk || node.removed) {
      removedThrough = node.end;
    } else if (
      node.main &&
      node.remainingText > (main?.remainingText ?? 0) &&
      node.remainingText >= root.remainingText * MAIN_TEXT_SHARE
    ) {
      main = node;
    }
  }
  return main;
}

function projectHtml(
  html: string,
  nodes: ElementSpan[],
  includeChrome: boolean,
  main?: ElementSpan,
): string {
  const end = main?.end ?? html.length;
  const pieces: string[] = [];
  let cursor = main?.start ?? 0;
  for (const node of nodes) {
    if (node.start < cursor || (!node.hardJunk && (includeChrome || !node.removed))) continue;
    if (node.start >= end) break;
    pieces.push(html.slice(cursor, node.start), node.name ? " " : "");
    cursor = node.end;
  }
  pieces.push(html.slice(cursor, end));
  return pieces.join("");
}

export function readableMainContent(html: string): string {
  const source = withoutCommentsAndCode(html);
  const { root, nodes } = scanElements(source);
  markJunk(root, nodes);
  const main = findMain(root, nodes);
  const filtered = projectHtml(source, nodes, false, main);
  const text = textWithTables(filtered);
  if (text.length >= MIN_CLEAN_TEXT_LENGTH || (!main && !nodes.some((node) => node.removed))) {
    return text;
  }
  const fallback = textWithTables(projectHtml(source, nodes, true));
  return fallback.length > text.length ? fallback : text;
}

const LABEL = String.raw`\[(?:\\[^\r\n]|[^[\]\\\r\n])*\]`;
const DESTINATION = String.raw`\((?:\\[^\r\n]|[^()\\\r\n]|\((?:\\[^\r\n]|[^()\\\r\n])*\))*\)`;
const MARKDOWN_LINK = `${LABEL}(?:${DESTINATION}|${LABEL})`;
const MARKDOWN_IMAGE = new RegExp(`!${MARKDOWN_LINK}`, "g");
const LINK_ONLY_ITEM = new RegExp(`(?:${MARKDOWN_LINK}|<https?://[^<>\\s]+>)\\s*`, "iy");
const LIST_PREFIX = /^(?:[-+*]|\d+[.)])\s+/u;

function onlyLinks(text: string): boolean {
  const items = text.trim().replace(LIST_PREFIX, "");
  LINK_ONLY_ITEM.lastIndex = 0;
  for (let match = LINK_ONLY_ITEM.exec(items); match; match = LINK_ONLY_ITEM.exec(items)) {
    if (LINK_ONLY_ITEM.lastIndex === items.length) return true;
  }
  return false;
}

export function cleanMarkdown(text: string): string {
  const lines = text.replace(MARKDOWN_IMAGE, "").split(/\r\n?|\n/);
  const kept: string[] = [];
  let runStart = 0;
  for (let index = 0; index <= lines.length; index += 1) {
    const line = lines[index];
    if (line !== undefined && onlyLinks(line)) continue;
    if (index - runStart < MIN_LINK_ONLY_LINES) {
      for (let link = runStart; link < index; link += 1) kept.push(lines[link]!);
    }
    if (line !== undefined) kept.push(line);
    runStart = index + 1;
  }
  return kept.join("\n").trim();
}
