const META_SCAN_BYTES = 4_096;
const RAW_TEXT_TAGS = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
]);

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
  const firstSeparator = contentType.indexOf(";");
  if (firstSeparator === -1) return undefined;

  const tokens = /;|"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|=\s*'[^']*(?:'|$)/g;
  let parameterStart = firstSeparator + 1;
  tokens.lastIndex = parameterStart;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(contentType)) !== null) {
    if (token[0] !== ";") continue;
    const charset = charsetParameter(contentType.slice(parameterStart, token.index));
    if (charset !== undefined) return charset;
    parameterStart = tokens.lastIndex;
  }
  return charsetParameter(contentType.slice(parameterStart));
}

function charsetParameter(parameter: string): string | undefined {
  const match = /^\s*charset\s*=(.*)$/is.exec(parameter);
  if (match === null) return undefined;

  const label = match[1].trim();
  const quoted = /^(?:"((?:[^"\\]|\\[\s\S])*)"|'([^']*)')$/.exec(label);
  return (quoted?.[1]?.replace(/\\([\s\S])/g, "$1") ?? quoted?.[2] ?? label).trim();
}

function metaCharset(bytes: Uint8Array, contentType: string): string | undefined {
  if (contentType && contentType !== "text/html" && contentType !== "application/xhtml+xml") {
    return undefined;
  }

  const prefix = new TextDecoder().decode(bytes.subarray(0, META_SCAN_BYTES));
  const tags =
    /<!--[\s\S]*?(?:-->|$)|<(\/?[a-z][a-z0-9:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  let tag: RegExpExecArray | null;
  while ((tag = tags.exec(prefix)) !== null) {
    const [, tagName, source] = tag;
    const name = tagName?.toLowerCase();
    if (name === undefined) continue;
    if (name === "plaintext") break;
    if (RAW_TEXT_TAGS.has(name)) {
      if (contentType === "application/xhtml+xml" && source.endsWith("/")) continue;
      const end = skipRawText(prefix, name, tags.lastIndex);
      if (end === undefined) break;
      tags.lastIndex = end;
      continue;
    }
    if (name !== "meta") continue;

    const attributes = metaAttributes(source);
    const charset = attributes.get("charset")?.trim();
    if (charset !== undefined) return charset;
    if (attributes.get("http-equiv")?.toLowerCase() !== "content-type") continue;

    const pragmaCharset = contentTypeCharset(attributes.get("content") ?? null);
    if (pragmaCharset !== undefined) return pragmaCharset;
  }

  return undefined;
}

function skipRawText(prefix: string, name: string, start: number): number | undefined {
  const endTag = new RegExp(`</${name}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, "gi");
  endTag.lastIndex = start;
  return endTag.test(prefix) ? endTag.lastIndex : undefined;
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
