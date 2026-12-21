import { clampText } from "./imageCandidate";
import type { ImageDescriptionInput, ImageDescriptionSource } from "./imageDescriptionTypes";

export const MAX_DESCRIPTION_CHARS = 300;

const FILE_NAME = /^[^\s/\\]+\.(?:jpe?g|png|gif|webp|avif|svg|bmp|tiff?|heic)$/i;
const CAMERA_NAME =
  /^(?:img|dsc|dscn|dscf|pxl|pic|image|photo|picture|figure|fig|screenshot)[\s_-]*\d[\w-]*$/i;
const BARE_LABEL = /^(?:image|photo|picture|figure|fig|img|pic|graphic)$/i;
const UNSAFE_CHARS = /[\p{Cc}\u202A-\u202E\u2066-\u2069\uE000\uE001]/gu;
const NO_LETTERS = /^[\d\p{P}\p{S}\s]+$/u;

/** Tells whether an alt text says nothing: empty, the page title, a file name, a bare label or only digits. */
export function isJunkAlt(alt: string, pageTitle?: string): boolean {
  const text = alt.replace(/\s+/g, " ").trim();
  if (!text) return true;
  if (pageTitle && text.toLowerCase() === pageTitle.replace(/\s+/g, " ").trim().toLowerCase()) {
    return true;
  }
  return (
    FILE_NAME.test(text) || CAMERA_NAME.test(text) || BARE_LABEL.test(text) || NO_LETTERS.test(text)
  );
}

/** Strips control and bidirectional characters, collapses whitespace and clamps to the description limit. */
export function cleanDescription(text: string | undefined): string | undefined {
  return clampText(text?.replace(UNSAFE_CHARS, " "), MAX_DESCRIPTION_CHARS);
}

function usable(text: string | undefined, pageTitle?: string): string | undefined {
  const clamped = cleanDescription(text);
  return clamped && !isJunkAlt(clamped, pageTitle) ? clamped : undefined;
}

/**
 * Chooses the first usable text for an image: alt text, the caption, a title or label attribute or
 * structured data, then the text around it. Returns undefined when none is usable.
 */
export function describeImage(
  input: ImageDescriptionInput,
): { text: string; source: ImageDescriptionSource } | undefined {
  const alt = usable(input.alt, input.pageTitle);
  if (alt) return { text: alt, source: "alt" };
  const caption = cleanDescription(input.caption);
  if (caption) return { text: caption, source: "caption" };
  for (const value of [input.title, input.ariaLabel, input.jsonLd]) {
    const attribute = usable(value, input.pageTitle);
    if (attribute) return { text: attribute, source: "attribute" };
  }
  const context = cleanDescription(
    [input.before, input.after].filter((part) => part?.trim()).join(" "),
  );
  return context ? { text: context, source: "context" } : undefined;
}
