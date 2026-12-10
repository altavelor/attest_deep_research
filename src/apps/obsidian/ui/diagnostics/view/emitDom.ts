import { ElementNode, ReportNode, isTextNode, lazyBody, sanitize } from "./tree";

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
    if (node.lazy) emitLazyBody(element, node);
  }
}

function emitLazyBody(element: HTMLElement, node: ElementNode): void {
  const draw = () => emitDom(element, lazyBody(node));
  if (element.hasAttribute("open")) {
    draw();
    return;
  }
  const onToggle = () => {
    if (!(element as HTMLDetailsElement).open) return;
    element.removeEventListener("toggle", onToggle);
    draw();
  };
  element.addEventListener("toggle", onToggle);
}
