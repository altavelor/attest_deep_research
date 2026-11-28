import { ReportNode, isTextNode } from "@apps/obsidian/ui/diagnostics/view/tree";

export function plainText(node: ReportNode): string {
  return isTextNode(node) ? node.text : node.children.map(plainText).join("");
}

export function findAll(
  node: ReportNode | null,
  predicate: (element: Exclude<ReportNode, { text: string }>) => boolean,
): Exclude<ReportNode, { text: string }>[] {
  if (!node || isTextNode(node)) return [];
  return [
    ...(predicate(node) ? [node] : []),
    ...node.children.flatMap((child) => findAll(child, predicate)),
  ];
}

export function rowTexts(node: ReportNode | null): string[][] {
  return findAll(node, (element) => element.tag === "tr").map((row) => row.children.map(plainText));
}
