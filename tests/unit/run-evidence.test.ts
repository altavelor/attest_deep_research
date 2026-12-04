import type { ResearchEvidenceSnapshot } from "@application/sources";
import { selectRunEvidence } from "@application/sources/runEvidence";
import { citation, markdownSource, retrieved, webSource } from "../support/factories";

describe("selectRunEvidence", () => {
  it("retains notes, opened pages and cited hits before filling the remaining spaces in registration order", () => {
    const rows = [
      { openedCount: 1, unreadKept: 22 },
      { openedCount: 25, unreadKept: 0 },
    ];
    for (const { openedCount, unreadKept } of rows) {
      const note = retrieved("note", markdownSource("note.md"), "Note text");
      const web = Array.from({ length: 30 }, (_, index) =>
        retrieved(
          `web:${index}`,
          { ...webSource(`https://example.com/${index}`), wasContentFetched: index < openedCount },
          "Page text",
        ),
      );
      const evidence = [note, ...web];
      const snapshot: ResearchEvidenceSnapshot = {
        evidence,
        citations: evidence.map(({ id, source }) => citation(id, source)),
        provenance: evidence.map(({ id }) => ({ evidenceId: id, calls: [] })),
      };

      const selected = selectRunEvidence(
        snapshot,
        "Identifier [web:29] and URL [url:HTTPS://EXAMPLE.com:443/27#section](https://example.com/28). Code `[web:28]`.",
      );

      const keptIds = [
        note.id,
        ...web.slice(0, openedCount + unreadKept).map(({ id }) => id),
        "web:27",
        "web:29",
      ];
      expect(selected.evidence.map(({ id }) => id)).toEqual(keptIds);
      expect(selected.citations.map(({ id }) => id)).toEqual(keptIds);
      expect(selected.provenance.map(({ evidenceId }) => evidenceId)).toEqual(keptIds);
    }
  });
});
