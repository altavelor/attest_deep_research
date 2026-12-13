import type { AnswerArtifact } from "@core/media";
import type { RetrievedChunk } from "@core/model";
import { extractAnswerBlocks } from "@core/research/deepResearch";
import { resolveArtifactCitations } from "@application/sources";

const BRACKETS = /^\[|\]$/gu;

/**
 * Turns the chart and block fences of an Instant answer into artifacts, naming each cited prompt
 * label by the id of its evidence.
 */
export function readInstantBlocks(
  answerText: string,
  byLabel: ReadonlyMap<string, string>,
  evidence: readonly RetrievedChunk[],
): { markdown: string; artifacts?: AnswerArtifact[] } {
  const { markdown, blocks } = extractAnswerBlocks(answerText);
  if (blocks.length === 0) return { markdown };
  const evidenceId = (cited: string): string =>
    byLabel.get(cited.replace(BRACKETS, "").toUpperCase()) ?? cited;
  const named = blocks.map((block) =>
    block.type === "image-gallery" || !block.citationIds
      ? block
      : { ...block, citationIds: block.citationIds.map(evidenceId) },
  );
  return { markdown, artifacts: resolveArtifactCitations(named, evidence) };
}
