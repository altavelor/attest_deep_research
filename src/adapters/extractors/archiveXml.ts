import { decodeXmlEntities } from "./common";

export interface XmlBlock {
  tag: string;
  inner: string;
  innerStart: number;
  innerEnd: number;
  end: number;
}

/**
 * Walks the non-overlapping `<tag ...>...</tag>` blocks of an XML string in order, in time linear
 * in its length. A block whose closing tag lies further than `maxInner` characters from the end of
 * its opening tag is skipped.
 */
export function* xmlBlocks(xml: string, tag: string, maxInner = Infinity): Generator<XmlBlock> {
  const escaped = tag.replace(/[^\w]/g, "\\$&");
  const open = new RegExp(`<${escaped}\\b`, "gi");
  const close = new RegExp(`</${escaped}>`, "gi");
  let tagEnd = -1;
  let closeAt = -1;
  let closeLength = 0;

  for (let match = open.exec(xml); match; match = open.exec(xml)) {
    if (tagEnd < match.index) {
      tagEnd = xml.indexOf(">", match.index);
      if (tagEnd === -1) return;
    }
    const innerStart = tagEnd + 1;
    if (closeAt < innerStart) {
      close.lastIndex = innerStart;
      const found = close.exec(xml);
      if (!found) return;
      closeAt = found.index;
      closeLength = found[0].length;
    }
    if (closeAt - innerStart > maxInner) continue;
    const end = closeAt + closeLength;
    const tag = xml.slice(match.index, innerStart);
    yield { tag, inner: xml.slice(innerStart, closeAt), innerStart, innerEnd: closeAt, end };
    open.lastIndex = end;
  }
}

/** Walks the opening tags named `tag`, `<tag ...>`, in time linear in the length of the XML. */
export function* xmlTags(xml: string, tag: string): Generator<string> {
  const open = new RegExp(`<${tag.replace(/[^\w]/g, "\\$&")}\\b`, "gi");
  let tagEnd = -1;
  for (let match = open.exec(xml); match; match = open.exec(xml)) {
    if (tagEnd < match.index) {
      tagEnd = xml.indexOf(">", match.index);
      if (tagEnd === -1) return;
    }
    yield xml.slice(match.index, tagEnd + 1);
  }
}

/** Decodes XML entities, keeping the text as it is when one names no valid character. */
export function safeDecodeXml(value: string): string {
  try {
    return decodeXmlEntities(value);
  } catch {
    return value;
  }
}

/** Reads a quoted attribute of one tag, trimmed; an empty value counts as absent. */
export function attribute(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[^\w]/g, "\\$&");
  const match = new RegExp(`(?:^|[^\\w.:-])${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(
    tag,
  );
  return (match?.[1] ?? match?.[2])?.trim() || undefined;
}

export function joinArchivePath(directory: string, relative: string): string {
  const target = relative.split(/[?#]/)[0] ?? "";
  if (!directory || target.startsWith("/")) return target.replace(/^\//, "");
  const segments = [...directory.split("/"), ...target.split("/")];
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") resolved.pop();
    else resolved.push(segment);
  }
  return resolved.join("/");
}
