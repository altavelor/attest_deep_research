import { ReportNode, isTextNode, sanitize } from "./tree";

/** Appends a report tree to a parent through text nodes and element attributes only, never through markup strings. */
export function emitDom(parent: HTMLElement, nodes: readonly ReportNode[]): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      parent.appendText(String(node.text));
      continue;
    }
    const { tag, attrs } = sanitize(node);
    const element = parent.createEl(tag, node.cls ? { cls: node.cls } : undefined);
    for (const [name, value] of attrs) element.setAttribute(name, value);
    emitDom(element, node.children);
  }
}
