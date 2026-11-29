import { RetrievedChunk } from "@core/model";
import {
  isMarkdownCodeIndex,
  markdownBracketOccurrences,
  markdownCodeRanges,
} from "@core/research";
import { validatePublicWebUrl } from "@application/sources/WebUrlPolicy";
import { claimBefore, contentStems, coverage, dominantScript } from "./citationSupport";

const COVERAGE_THRESHOLD = 0.25;

const MIN_CLAIM_STEMS = 3;

const CLAIM_LOOKBACK_CHARS = 1200;

export interface CitationVerificationOptions {
  urlToEvidenceId: ReadonlyMap<string, string>;
  onCitation?: (citation: { label: string; index: number }) => void;
}

/**
 * Returns the distinct evidence ids for which at least one occurrence's claim, the sentence before
 * the citation, shares too few word stems with the cited chunk and its source title. A label with
 * mixed occurrences counts as unverified; claims in another script than the source are not judged.
 * Unknown ids are handled separately (unknownCitationIds).
 */
export function verifyCitations(
  answerText: string,
  evidence: readonly RetrievedChunk[],
  options: CitationVerificationOptions,
): string[] {
  const chunkSupport = new Map<
    string,
    { stems: Set<string>; script: ReturnType<typeof dominantScript> }
  >();
  for (const chunk of evidence) {
    const text = `${chunk.source.title} ${chunk.text}`;
    chunkSupport.set(chunk.id, { stems: contentStems(text), script: dominantScript(text) });
  }

  const unverified = new Set<string>();

  const evidenceIds = new Set(evidence.map((chunk) => chunk.id));
  for (const occurrence of citationOccurrences(answerText, evidenceIds)) {
    const token = occurrence.label;
    options.onCitation?.({ label: token, index: occurrence.index });
    const evidenceId = resolveToken(token, options.urlToEvidenceId);
    if (!evidenceId) {
      continue;
    }
    const target = chunkSupport.get(evidenceId);
    if (!target) {
      continue;
    }

    const claim = claimBefore(
      answerText.slice(Math.max(0, occurrence.index - CLAIM_LOOKBACK_CHARS), occurrence.index),
    );
    const claimStems = claim === null ? new Set<string>() : contentStems(claim);
    if (claim === null || claimStems.size < MIN_CLAIM_STEMS) {
      continue;
    }
    const claimScript = dominantScript(claim);
    if (claimScript !== null && target.script !== null && claimScript !== target.script) {
      continue;
    }

    if (coverage(claimStems, target.stems) < COVERAGE_THRESHOLD) {
      unverified.add(evidenceId);
    }
  }

  return [...unverified];
}

/**
 * Bracket tokens to verify. A `[url:…]` handle written as a Markdown link keeps
 * its destination until normalization runs, so it is collected here as well.
 */
function citationOccurrences(
  answerText: string,
  evidenceIds: ReadonlySet<string>,
): Array<{ label: string; index: number }> {
  const occurrences = markdownBracketOccurrences(answerText, evidenceIds);
  const seen = new Set(occurrences.map((occurrence) => occurrence.index));
  const codeRanges = markdownCodeRanges(answerText);
  for (const match of answerText.matchAll(/\[(url:[^\]\n]{1,200})\]\(/gu)) {
    const index = match.index ?? 0;
    if (seen.has(index) || isMarkdownCodeIndex(index, codeRanges)) continue;
    occurrences.push({ label: match[1].trim(), index, length: match[0].length - 1 });
  }
  return occurrences.sort((left, right) => left.index - right.index);
}

function resolveToken(token: string, urlToEvidenceId: ReadonlyMap<string, string>): string | null {
  if (token.startsWith("url:")) {
    const validated = validatePublicWebUrl(token.slice("url:".length).trim());
    return validated.ok ? (urlToEvidenceId.get(validated.url) ?? null) : null;
  }
  return token;
}
