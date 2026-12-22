import type { ChatWebPages, PageFetchProvider } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { isBotCheckPage, pageFingerprint, PDF_RESPONSE_BYTES } from "@core/web";

export async function refreshChatWebPage(
  pages: ChatWebPages,
  fetch: PageFetchProvider["fetchPage"],
  url: string,
  options: {
    evidenceId: string;
    signal: AbortSignal;
    cited?: boolean;
    maxPdfResponseBytes?: number;
  },
): Promise<boolean> {
  const { evidenceId, signal, cited } = options;
  const safe = validatePublicWebUrl(url);
  if (!safe.ok || signal.aborted) return false;

  const old = await pages.get(evidenceId);
  if (signal.aborted) return false;
  const result = await fetch(safe.url, {
    signal,
    timeoutMs: 30_000,
    totalTimeoutMs: 60_000,
    maxResponseBytes: 16_777_216,
    maxPdfResponseBytes: options.maxPdfResponseBytes ?? PDF_RESPONSE_BYTES,
    ...(old?.pdf?.noText ? { acceptNoText: true } : {}),
    maxContentChars: pages.maxPageChars,
  });
  if (
    signal.aborted ||
    result?.ok !== true ||
    typeof result.finalUrl !== "string" ||
    typeof result.content !== "string" ||
    typeof result.contentType !== "string" ||
    typeof result.truncated !== "boolean"
  )
    return false;

  const final = validatePublicWebUrl(result.finalUrl);
  const text = result.content.slice(0, pages.maxPageChars);
  if (!final.ok || !text.trim() || isBotCheckPage(text)) return false;

  const saved = await pages.save(
    {
      evidenceId,
      url: safe.url,
      finalUrl: final.url,
      title: old?.title || safe.url,
      snippet: old?.snippet ?? "",
      contentType: result.contentType,
      version: pageFingerprint(text),
      truncated: result.truncated || text.length < result.content.length,
      images: Array.isArray(result.pageImages) ? result.pageImages : undefined,
      links: result.pageLinks?.length ? result.pageLinks : undefined,
      ...(result.pdf ? { pdf: result.pdf } : {}),
      status: "found",
      text,
    },
    signal,
    { cited, deliberate: true },
  );
  if (!saved || signal.aborted) return false;

  await pages.embed(evidenceId, signal, { url: saved.url, finalUrl: saved.finalUrl });
  return true;
}
