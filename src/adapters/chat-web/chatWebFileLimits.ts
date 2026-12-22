export const CHAT_WEB_MANIFEST_BYTES = 50_000_000;
export const CHAT_WEB_VECTOR_FILE_BYTES = 50_000_000;

export function chatWebVectorFileLimit(relativePath: string): number {
  return relativePath === "manifest.json" ? 64_000 : CHAT_WEB_VECTOR_FILE_BYTES;
}
