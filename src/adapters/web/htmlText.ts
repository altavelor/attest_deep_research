const TAG = String.raw`<[a-z!/?](?:[^>=]+|=\s*"[^"]*"(?=\s|>|/>)|=\s*'[^']*'(?=\s|>|/>)|=)*>?`;
const COMMENT = String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))`;
const CODE = String.raw`<script\b[\s\S]*?(?:</script\s*>|$)|<style\b[\s\S]*?(?:</style\s*>|$)`;
const TOKEN = `(${COMMENT}|${CODE})|${TAG}`;
const UNSEEN_OR_TAG = new RegExp(TOKEN, "gi");

export const MARKUP = new RegExp(TAG, "gi");

const TAG_OPENING = /^<[^\s/>]+/u;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;

/** Reads attributes without treating the contents of another attribute as markup. */
export function* tagAttributes(token: string): Iterable<[string, string]> {
  for (const [, name, double, single, bare] of token.replace(TAG_OPENING, "").matchAll(ATTRIBUTE)) {
    yield [name.toLowerCase(), double ?? single ?? bare ?? ""];
  }
}

/** Distinguishes a closing slash from the final character of an unquoted attribute. */
export function hasSelfClosingSlash(token: string): boolean {
  if (!token.endsWith("/>")) return false;
  const attributes = token.replace(TAG_OPENING, "");
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    if (match[4] !== undefined && match.index + match[0].length === attributes.length - 1) {
      return false;
    }
  }
  return true;
}

const TAG_NAME = /^<\/?[a-z][\w-]*/i;

/** Reads the name of a whole tag token, empty for a comment or a declaration. */
export function tagName(token: string): string {
  const prefix = token.match(TAG_NAME)?.[0];
  return prefix?.slice(token[1] === "/" ? 2 : 1).toLowerCase() ?? "";
}

export function tagOf(token: string): { closing: boolean; name: string } {
  return { closing: token[1] === "/", name: tagName(token) };
}

export const VOID_TAG = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function nameLetter(code: number): boolean {
  const lower = code | 32;
  return lower >= 97 && lower <= 122;
}

function nameCharacter(code: number): boolean {
  return nameLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 95;
}

/** Reads simple tags without allocating match arrays and uses the shared grammar for other markup. */
export class PageTagReader {
  start = 0;
  end = 0;
  name = "";
  closing = false;
  unseen = false;
  hasAttributes = false;
  private readonly complex = new RegExp(TOKEN, "iy");

  constructor(private readonly html: string) {}

  next(): boolean {
    const html = this.html;
    for (
      let start = html.indexOf("<", this.end);
      start >= 0;
      start = html.indexOf("<", start + 1)
    ) {
      const closing = html.charCodeAt(start + 1) === 47;
      const first = start + (closing ? 2 : 1);
      if (nameLetter(html.charCodeAt(first))) {
        let end = first + 1;
        while (nameCharacter(html.charCodeAt(end))) end += 1;
        if (html.charCodeAt(end) === 62) {
          const name = html.slice(first, end).toLowerCase();
          if (closing || (name !== "script" && name !== "style")) {
            this.start = start;
            this.end = end + 1;
            this.name = name;
            this.closing = closing;
            this.unseen = false;
            this.hasAttributes = false;
            return true;
          }
        }
      }

      this.complex.lastIndex = start;
      const match = this.complex.exec(html);
      if (!match) continue;
      const token = match[0];
      const unseen = match[1] !== undefined;
      if (!unseen && !token.endsWith(">")) return false;
      this.start = start;
      this.end = start + token.length;
      this.name = unseen ? "" : tagName(token);
      this.closing = closing;
      this.unseen = unseen;
      this.hasAttributes = token.length > this.name.length + 2;
      return true;
    }
    return false;
  }
}

/** Removes comments, scripts and styles, passing over whole tags so attribute values start none. */
export function withoutCommentsAndCode(html: string): string {
  return html.replace(UNSEEN_OR_TAG, (token, unseen?: string) =>
    unseen === undefined ? token : " ",
  );
}

/** Replaces every closed tag with a space and decodes entities, in time linear in the input. */
export function stripHtml(html: string): string {
  const stripped = html.replace(/<[^>]*>?/g, (tag) =>
    tag.length > 2 && tag.endsWith(">") ? " " : tag,
  );
  return decodeHtmlEntities(stripped);
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:amp|lt|gt|quot|#39|#x([0-9a-f]+)|#(\d+));/gi,
    (entity, hex: string | undefined, decimal: string | undefined) => {
      if (hex !== undefined) return safeFromCodePoint(Number.parseInt(hex, 16), entity);
      if (decimal !== undefined) return safeFromCodePoint(Number.parseInt(decimal, 10), entity);
      return NAMED_ENTITIES[entity.toLowerCase()] ?? entity;
    },
  );
}

const NAMED_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function safeFromCodePoint(codepoint: number, fallback: string): string {
  if (!Number.isFinite(codepoint) || codepoint < 0 || codepoint > 0x10ffff) return fallback;
  return String.fromCodePoint(codepoint);
}
