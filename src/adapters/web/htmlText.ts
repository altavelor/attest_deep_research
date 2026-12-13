const TAG = String.raw`<[a-z!/?](?:[^>=]+|=\s*"[^"]*"(?=\s|>|/>)|=\s*'[^']*'(?=\s|>|/>)|=)*>?`;
const COMMENT = String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))`;
const CODE = String.raw`<script\b[\s\S]*?(?:</script\s*>|$)|<style\b[\s\S]*?(?:</style\s*>|$)`;
const UNSEEN_OR_TAG = new RegExp(`(${COMMENT}|${CODE})|${TAG}`, "gi");

export const MARKUP = new RegExp(TAG, "gi");

const TAG_OPENING = /^<[^\s/>]+/u;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;

/** Reads attributes without treating the contents of another attribute as markup. */
export function* tagAttributes(token: string): Iterable<[string, string]> {
  for (const [, name, double, single, bare] of token.replace(TAG_OPENING, "").matchAll(ATTRIBUTE)) {
    yield [name.toLowerCase(), double ?? single ?? bare ?? ""];
  }
}

/** Reads the name of a whole tag token, empty for a comment or a declaration. */
export function tagOf(token: string): { closing: boolean; name: string } {
  const [, slash, name = ""] = /^<(\/?)([a-z][\w-]*)/i.exec(token) ?? [];
  return { closing: slash === "/", name: name.toLowerCase() };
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
