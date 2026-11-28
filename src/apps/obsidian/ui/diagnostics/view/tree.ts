export const REPORT_TAGS = [
  "div",
  "span",
  "p",
  "h3",
  "h4",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "dl",
  "dt",
  "dd",
  "ul",
  "li",
  "details",
  "summary",
  "code",
  "pre",
  "a",
  "nav",
  "main",
  "header",
  "strong",
] as const;

export type ReportTag = (typeof REPORT_TAGS)[number];

export interface TextNode {
  text: string;
}

export interface ElementNode {
  tag: ReportTag;
  cls?: string;
  attrs?: Record<string, string>;
  children: readonly ReportNode[];
}

export type ReportNode = ElementNode | TextNode;

export type ReportChild = ReportNode | string | number | null | undefined | false;

const TAG_SET: ReadonlySet<string> = new Set(REPORT_TAGS);
const ATTRIBUTE_NAME = /^(?:id|href|title|colspan|open|dir|role|aria-[a-z]+)$/;

/** Creates an element node; strings and numbers become text nodes while null, undefined, false and empty-string children are dropped. */
export function el(
  tag: ReportTag,
  cls: string | undefined,
  ...children: ReportChild[]
): ElementNode {
  const nodes: ReportNode[] = [];
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === "") continue;
    nodes.push(typeof child === "string" || typeof child === "number" ? text(child) : child);
  }
  return cls ? { tag, cls, children: nodes } : { tag, children: nodes };
}

export function text(value: string | number): TextNode {
  return { text: String(value) };
}

/** Returns a copy of the element carrying the given attributes in addition to its own. */
export function withAttrs(node: ElementNode, attrs: Record<string, string>): ElementNode {
  return { ...node, attrs: { ...node.attrs, ...attrs } };
}

export function compact(nodes: readonly (ReportNode | null | false)[]): ReportNode[] {
  return nodes.filter((node): node is ReportNode => node !== null && node !== false);
}

export function isTextNode(node: ReportNode): node is TextNode {
  return "text" in node;
}

export interface SanitizedElement {
  tag: ReportTag;
  attrs: [string, string][];
}

/** Applies the tag whitelist, the attribute whitelist and the in-page-only href rule shared by both emitters. */
export function sanitize(node: ElementNode): SanitizedElement {
  const tag: ReportTag = TAG_SET.has(node.tag) ? node.tag : "span";
  const attrs: [string, string][] = [];
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (!ATTRIBUTE_NAME.test(name) || typeof value !== "string") continue;
    if (name === "href" && !value.startsWith("#")) continue;
    attrs.push([name, value]);
  }
  return { tag, attrs };
}
