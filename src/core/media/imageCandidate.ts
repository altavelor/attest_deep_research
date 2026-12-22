import { AnswerImage, ARTIFACT_LIMITS, ATTACHMENT_SOURCE_URL, isChatImageId } from "./artifacts";
import type { ImageDescriptionSource } from "./imageDescriptionTypes";
import { EligibleImageFormat, isSafeVaultImagePath, validateImageUrl } from "./imagePolicy";
import type { ImagePosition } from "./imageRange";
import { isPageRenderSource, type PageRenderSource } from "./pageLocator";

export type ImageCandidateOrigin = "provider" | "page" | "document" | "attachment";

export interface ImageCandidate {
  id: string;
  origin: ImageCandidateOrigin;
  format?: EligibleImageFormat;
  thumbnailUrl?: string;
  fullUrl?: string;
  vaultSource?: { documentPath: string; locator: string; contentHash?: string };
  /** Id of a picture the chat already stored, which is read from the store to be shown. */
  chatImage?: string;
  /** A page of a web PDF, drawn again from the downloaded file when it is needed. */
  pageRender?: PageRenderSource;
  alt: string;
  caption?: string;

  sourceUrl: string;
  sourceLabel: string;
  licenceName?: string;
  licenceUrl?: string;

  licensed?: boolean;
  width?: number;
  height?: number;
  description?: string;
  descriptionSource?: ImageDescriptionSource;
  position?: ImagePosition;
}

export function clampText(value: string | undefined, maxLength: number): string | undefined {
  const collapsed = value?.replace(/\s+/g, " ").trim();
  if (!collapsed) return undefined;
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 1)}…` : collapsed;
}

/**
 * Converts a candidate into the persisted answer image, dropping anything the
 * artifact contract forbids. Returns undefined when the candidate has no hotlinkable URL,
 * contained vault source, stored picture or web PDF page to draw.
 */
export function toAnswerImage(candidate: ImageCandidate): AnswerImage | undefined {
  const thumbnailUrl = safeUrl(candidate.thumbnailUrl);
  const fullUrl = safeUrl(candidate.fullUrl);
  const vaultSource =
    candidate.vaultSource && isSafeVaultImagePath(candidate.vaultSource.documentPath)
      ? {
          documentPath: candidate.vaultSource.documentPath,
          locator: candidate.vaultSource.locator.slice(0, 512),
          ...(candidate.vaultSource.contentHash
            ? { contentHash: candidate.vaultSource.contentHash.slice(0, 128) }
            : {}),
        }
      : undefined;
  const pageRender = isPageRenderSource(candidate.pageRender) ? candidate.pageRender : undefined;
  const chatImage = isChatImageId(candidate.chatImage) ? candidate.chatImage : undefined;
  if (!thumbnailUrl && !fullUrl && !vaultSource && !pageRender && !chatImage) return undefined;

  const sourceUrl =
    chatImage && candidate.sourceUrl === ATTACHMENT_SOURCE_URL
      ? ATTACHMENT_SOURCE_URL
      : safeUrlOrVaultLink(candidate.sourceUrl, vaultSource?.documentPath);
  if (!sourceUrl) return undefined;

  return {
    id: candidate.id,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(fullUrl ? { fullUrl } : {}),
    ...(vaultSource ? { vaultSource } : {}),
    ...(chatImage ? { chatImage } : {}),
    alt: clampText(candidate.alt, ARTIFACT_LIMITS.altLength) ?? "",
    ...(clampText(candidate.caption, ARTIFACT_LIMITS.captionLength)
      ? { caption: clampText(candidate.caption, ARTIFACT_LIMITS.captionLength)! }
      : {}),
    sourceUrl,
    sourceLabel: clampText(candidate.sourceLabel, ARTIFACT_LIMITS.titleLength) ?? sourceUrl,
    ...(candidate.licensed && candidate.licenceName
      ? { licenceName: clampText(candidate.licenceName, ARTIFACT_LIMITS.labelLength)! }
      : {}),
    ...(candidate.licensed && safeUrl(candidate.licenceUrl)
      ? { licenceUrl: safeUrl(candidate.licenceUrl)! }
      : {}),
    ...(candidate.licensed ? { licensed: true } : {}),
  };
}

function safeUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const checked = validateImageUrl(value);
  return checked.ok ? checked.url : undefined;
}

/** Attribution targets are pages (any public HTTPS URL) or the vault document itself. */
function safeUrlOrVaultLink(value: string, documentPath: string | undefined): string | undefined {
  const trimmed = value.trim();
  if (documentPath && trimmed === documentPath) return documentPath;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return documentPath;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return documentPath;
  if (url.username || url.password) return documentPath;
  url.hash = "";
  return url.toString().slice(0, ARTIFACT_LIMITS.urlLength);
}
