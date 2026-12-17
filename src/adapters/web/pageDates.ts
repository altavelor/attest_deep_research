import { scriptBlocks } from "./scriptData";

const JSON_LD_TYPE = /\btype\s*=\s*["']?application\/ld\+json/i;
const MAX_BLOCKS = 16;
const MAX_BLOCK_CHARS = 500_000;

function onlyDate(json: readonly string[], key: string): string | undefined {
  const field = new RegExp(`"${key}"\\s*:\\s*"(\\d{4}-\\d{2}-\\d{2})[^"]{0,40}"`, "g");
  const found = new Set<string>();
  for (const block of json) {
    for (const [, date] of block.matchAll(field)) found.add(date);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * Reads the publication and modification dates a page declares in its JSON-LD, as lines of text.
 * A date is left out when the page declares several different ones, as a listing does.
 */
export function declaredPageDates(html: string): string {
  if (!html.includes("ld+json")) return "";
  const json: string[] = [];
  for (const { attributes, code } of scriptBlocks(html)) {
    if (JSON_LD_TYPE.test(attributes) && code.length <= MAX_BLOCK_CHARS) json.push(code);
    if (json.length === MAX_BLOCKS) break;
  }
  const published = onlyDate(json, "datePublished");
  const updated = onlyDate(json, "dateModified");
  return [
    ...(published ? [`Published: ${published}`] : []),
    ...(updated && updated !== published ? [`Updated: ${updated}`] : []),
  ].join("\n");
}
