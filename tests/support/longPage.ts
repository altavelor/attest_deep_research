import type { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import type { ResearchToolsetFactory } from "@application/research";
import { retrieved, webSource } from "./factories";

const URL = "https://example.com/long";

/** Gives every toolset of a factory the evidence of one opened page longer than any page limit. */
export function withLongPage(factory: ResearchToolsetFactory): ResearchToolsetFactory {
  const source = { ...webSource(URL), wasContentFetched: true };
  const chunk = retrieved("web:long", source, "y".repeat(40_000));
  return (options) => {
    const created = factory(options);
    (created.evidence as ResearchEvidenceRegistry).importRegisteredSnapshot({
      evidence: [chunk],
      citations: [],
      provenance: [],
    });
    return created;
  };
}

/** Returns how much of that page a prompt carries. */
export function longestRun(content: string): number {
  return Math.max(0, ...(content.match(/y{100,}/g) ?? []).map((run) => run.length));
}
