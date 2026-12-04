/** Escapes untrusted text placed inside a tag-framed prompt so it cannot open or close a frame. */
export function escapePromptText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}

/** Keeps a field on one prompt line and replaces any unpaired UTF-16 surrogate. */
export function singleLinePromptText(text: string): string {
  return text.replace(/[\n\r\v\f\u0085\u2028\u2029]+/gu, " ").replace(/\p{Surrogate}/gu, "\uFFFD");
}
