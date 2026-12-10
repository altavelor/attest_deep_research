import { ReportNode, isTextNode, lazyBody, sanitize } from "./tree";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** Serialises a report tree into markup in which every text and attribute value is escaped. */
export function emitHtml(nodes: readonly ReportNode[]): string {
  return nodes.map(emitNode).join("");
}

function emitNode(node: ReportNode): string {
  if (isTextNode(node)) return escapeHtml(String(node.text));
  const { tag, attrs } = sanitize(node);
  const cls = node.cls ? ` class="${escapeHtml(node.cls)}"` : "";
  const attributes = attrs.map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join("");
  const body = node.lazy ? [...node.children, ...lazyBody(node)] : node.children;
  return `<${tag}${cls}${attributes}>${emitHtml(body)}</${tag}>`;
}
