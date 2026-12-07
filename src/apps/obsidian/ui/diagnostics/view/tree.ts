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
  lazy?: () => readonly ReportNode[];
}

export type ReportNode = ElementNode | TextNode;

export type ReportChild = ReportNode | string | number | null | undefined | false;

const TAG_SET: ReadonlySet<string> = new Set(REPORT_TAGS);
const ATTRIBUTE_NAME = /^(?:id|href|title|colspan|open|dir|role|aria-[a-z]+)$/;
const SECTION_HREF = /^#dr-[a-z0-9-]+$/;
const BUILT_NODES = new WeakSet<object>();

function built<T extends ReportNode>(node: T): T {
  BUILT_NODES.add(node);
  return node;
}

function isBuilt(value: unknown): value is ReportNode {
  return typeof value === "object" && value !== null && BUILT_NODES.has(value);
}

/** Creates an element node; strings and numbers become text nodes, while any child not produced by this module, including null, false and empty text, is dropped. */
export function el(
  tag: ReportTag,
  cls: string | undefined,
  ...children: ReportChild[]
): ElementNode {
  const nodes: ReportNode[] = [];
  for (const child of children) {
    if (child === "") continue;
    if (typeof child === "string" || typeof child === "number") nodes.push(text(child));
    else if (isBuilt(child)) nodes.push(child);
  }
  return built(cls ? { tag, cls, children: nodes } : { tag, children: nodes });
}

export function text(value: string | number): TextNode {
  return built({ text: String(value) });
}

/** Returns a copy of the element carrying the given attributes in addition to its own. */
export function withAttrs(node: ElementNode, attrs: Record<string, string>): ElementNode {
  return built({ ...node, attrs: { ...node.attrs, ...attrs } });
}

/** Returns a copy of the element whose body is built by the emitter only when it is first needed. */
export function withLazy(node: ElementNode, lazy: () => readonly ReportNode[]): ElementNode {
  return built({ ...node, lazy });
}

export const LAZY_FAILURE = "This part could not be drawn.";

/** Builds the body of a lazy element, or one failure line when the builder throws. */
export function lazyBody(node: ElementNode): readonly ReportNode[] {
  try {
    return node.lazy?.() ?? [];
  } catch {
    return [el("p", "dr-muted", LAZY_FAILURE)];
  }
}

export function compact(nodes: readonly (ReportNode | null | false)[]): ReportNode[] {
  return nodes.filter(isBuilt);
}

/** Returns the number of text characters under a node. */
export function textLength(node: ReportNode): number {
  return "text" in node
    ? node.text.length
    : node.children.reduce((sum, child) => sum + textLength(child), 0);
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
    if (name === "href" && !SECTION_HREF.test(value)) continue;
    attrs.push([name, value]);
  }
  return { tag, attrs };
}
