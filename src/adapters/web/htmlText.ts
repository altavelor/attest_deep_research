export function stripHtml(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "));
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
