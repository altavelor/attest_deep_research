const META_SCAN_BYTES = 4_096;

export function decodePageText(
  bytes: Uint8Array,
  contentTypeHeader: string | null,
  truncated: boolean,
): string {
  const charset =
    bomCharset(bytes) ??
    contentTypeCharset(contentTypeHeader) ??
    metaCharset(bytes, normalizedContentType(contentTypeHeader));
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder();
  }

  return decoder.decode(bytes, { stream: truncated });
}

export function normalizedContentType(value: string | null): string {
  return (value ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function bomCharset(bytes: Uint8Array): string | undefined {
  const [first, second, third] = bytes;
  if (first === 0xef && second === 0xbb && third === 0xbf) return "utf-8";
  if (first === 0xff && second === 0xfe) return "utf-16le";
  if (first === 0xfe && second === 0xff) return "utf-16be";
  return undefined;
}

function contentTypeCharset(contentType: string | null): string | undefined {
  if (contentType === null) return undefined;

  const parameters = /;\s*([^\s=;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^;]*))\s*(?=;|$)/g;
  for (const [, name, quoted, singleQuoted, bare] of contentType.matchAll(parameters)) {
    if (name.toLowerCase() === "charset") {
      return (quoted?.replace(/\\(.)/g, "$1") ?? singleQuoted ?? bare).trim();
    }
  }

  return undefined;
}

function metaCharset(bytes: Uint8Array, contentType: string): string | undefined {
  if (contentType && contentType !== "text/html" && contentType !== "application/xhtml+xml") {
    return undefined;
  }

  const prefix = new TextDecoder().decode(bytes.subarray(0, META_SCAN_BYTES));
  const tags =
    /<!--[\s\S]*?(?:-->|$)|<(\/?[a-z][a-z0-9:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  for (const [, name, source] of prefix.matchAll(tags)) {
    if (name?.toLowerCase() !== "meta") continue;

    const attributes = metaAttributes(source);
    const charset = attributes.get("charset")?.trim();
    if (charset !== undefined) return charset;
    if (attributes.get("http-equiv")?.toLowerCase() !== "content-type") continue;

    const pragmaCharset = contentTypeCharset(attributes.get("content") ?? null);
    if (pragmaCharset !== undefined) return pragmaCharset;
  }

  return undefined;
}

function metaAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const [, name, quoted, singleQuoted, bare] of source.matchAll(pattern)) {
    const key = name.toLowerCase();
    if (!attributes.has(key)) {
      attributes.set(key, quoted ?? singleQuoted ?? bare ?? "");
    }
  }
  return attributes;
}
