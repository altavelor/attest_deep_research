import { isDocumentReadTool, type UnreadWebEvidence } from "@core/research";
import {
  MAX_FINDING_CITATION_TOKENS,
  MAX_UNREAD_SOURCE_CHARS,
  MAX_UNREAD_SOURCES,
} from "@core/research/deepResearch";
import { redactUrlQuerySecrets } from "@shared";
import type { ResearchEvidenceSnapshot } from "./evidence";
import { validatePublicWebUrl } from "./WebUrlPolicy";

export function openedEvidenceIds(snapshot: ResearchEvidenceSnapshot): Set<string> {
  return new Set(
    snapshot.provenance
      .filter((entry) => entry.calls.some((call) => isDocumentReadTool(call.tool)))
      .map((entry) => entry.evidenceId),
  );
}

export function unreadWebChunks(snapshot: ResearchEvidenceSnapshot): { id: string; url: string }[] {
  const opened = openedEvidenceIds(snapshot);
  return snapshot.evidence.flatMap(({ id, source }) =>
    source.kind === "web" && !opened.has(id) ? [{ id, url: source.url }] : [],
  );
}

/** Validates and redacts public URLs before deduplicating and bounding the handoff. */
export function boundedUnreadUrls(urls: readonly string[]): string[] {
  const redacted = urls.flatMap((url) => {
    const raw = validatePublicWebUrl(url);
    if (!raw.ok) return [];
    const safe = validatePublicWebUrl(redactUrlQuerySecrets(raw.url));
    return safe.ok && safe.url.length <= MAX_UNREAD_SOURCE_CHARS ? [safe.url] : [];
  });
  return [...new Set(redacted)].slice(0, MAX_UNREAD_SOURCES);
}

/** Collects the unread page candidates before the evidence returned by the run is trimmed. */
export function summarizeUnreadWebEvidence(snapshot: ResearchEvidenceSnapshot): UnreadWebEvidence {
  const chunks = unreadWebChunks(snapshot);
  return {
    count: Math.min(new Set(chunks.map(({ id }) => id)).size, MAX_FINDING_CITATION_TOKENS),
    urls: boundedUnreadUrls(chunks.map(({ url }) => url)),
  };
}

/** Validates the bounded handoff against the public URL policy and the receiving run's scope. */
export function validateUnreadWebEvidence(
  value: unknown,
  allowedUrl: (url: string) => boolean,
  redact: (url: string) => string,
): UnreadWebEvidence | undefined {
  if (typeof value !== "object" || value === null || !("count" in value) || !("urls" in value)) {
    return undefined;
  }
  const { count, urls } = value;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > MAX_FINDING_CITATION_TOKENS ||
    !Array.isArray(urls) ||
    urls.length > MAX_UNREAD_SOURCES
  ) {
    return undefined;
  }

  const filtered = urls.flatMap((value: unknown) => {
    if (typeof value !== "string" || value.length > MAX_UNREAD_SOURCE_CHARS) return [];
    const raw = validatePublicWebUrl(value);
    if (!raw.ok || !allowedUrl(raw.url)) return [];
    const result = validatePublicWebUrl(redact(raw.url));
    return result.ok && allowedUrl(result.url) ? [result.url] : [];
  });
  return { count, urls: boundedUnreadUrls(filtered).slice(0, count) };
}
