import { decodeHtmlEntities, tagAttributes } from "./htmlText";

export const HARD_JUNK = new Set(["noscript", "svg", "nav", "header", "footer", "aside"]);
const JUNK_OUTSIDE_MAIN = new Set(["header", "aside"]);
export const CHROME_TAG = new Set([
  "form",
  "button",
  "select",
  "iframe",
  "dialog",
  "template",
  "menu",
]);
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
const COMMENT_NAMES = new Set(["comment", "comments"]);
export const LINK_CONTAINERS = new Set(["ul", "ol", "div", "aside"]);
const HIDDEN_STYLE = /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/i;

export interface ElementSpan {
  name: string;
  start: number;
  end: number;
  parent?: ElementSpan;
  dropped?: "hard" | "chrome" | "links";
  chrome: boolean;
  main: boolean;
  insideMain: boolean;
  comment: boolean;
  options: number;
  link: boolean;
  insideTable: boolean;
  hasTable: boolean;
  ownText: number;
  allText: number;
  remainingText: number;
  tableText: number;
  linkText: number;
  links: number;
}

function hidesContent(key: string, value: string): boolean {
  if (key === "hidden") return true;
  if (key === "aria-hidden") return value === "true";
  return key === "style" && HIDDEN_STYLE.test(value);
}

/** Tells whether the attributes of one opening tag hide the element from the reader. */
export function isHiddenTag(token: string): boolean {
  for (const [key, raw] of tagAttributes(token)) {
    if (hidesContent(key, decodeHtmlEntities(raw).trim().toLowerCase())) return true;
  }
  return false;
}

function withinMain(parent?: ElementSpan): boolean {
  return parent !== undefined && (parent.main || parent.insideMain);
}

function isHardJunk(name: string, parent?: ElementSpan): boolean {
  return HARD_JUNK.has(name) && !(JUNK_OUTSIDE_MAIN.has(name) && withinMain(parent));
}

/** Opens the record of one tracked element with what its name and position already decide. */
export function element(
  name: string,
  start: number,
  end: number,
  parent?: ElementSpan,
): ElementSpan {
  return {
    name,
    start,
    end,
    parent,
    dropped: isHardJunk(name, parent) ? "hard" : undefined,
    chrome: CHROME_TAG.has(name) && !(name === "select" && withinMain(parent)),
    main: name === "main" || name === "article",
    insideMain: withinMain(parent),
    comment: false,
    options: 0,
    link: false,
    insideTable: parent?.insideTable ?? false,
    hasTable: name === "table",
    ownText: 0,
    allText: 0,
    remainingText: 0,
    tableText: 0,
    linkText: 0,
    links: 0,
  };
}

/** Marks a node as a link, a landmark or chrome; a hidden tab panel and a disclosure button stay content. */
export function readAttributes(node: ElementSpan, token: string): void {
  let hidden = false;
  let tabPanel = false;
  let disclosure = false;
  for (const [key, raw] of tagAttributes(token)) {
    if (key === "aria-expanded") disclosure = node.name === "button";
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
      tabPanel ||= value === "tabpanel";
      node.chrome ||= CHROME_ROLES.has(value);
    } else if (key === "class" || key === "id") {
      const parts = value.split(/[\s_-]+/);
      node.chrome ||= parts.some((part) => CHROME_NAMES.has(part));
      node.comment ||= parts.some((part) => COMMENT_NAMES.has(part));
    } else {
      hidden ||= hidesContent(key, value);
    }
  }
  if (hidden && !tabPanel && JUNK_OUTSIDE_MAIN.has(node.name)) node.dropped = "hard";
  if (disclosure) node.chrome = false;
  node.chrome ||= hidden && !tabPanel;
}
