import { createTranslator } from "@adapters/i18n";
import { REQUIRED_INDEX_VERSION } from "@adapters/indexing";
import { indexRowStatus, relativeTimeText } from "@apps/obsidian/ui/settings/indexRowStatus";
import { enrichmentState, indexProfile, indexingState } from "../support/indexProfileFixtures";

const t = createTranslator("en").t;
const lastIndexedAt = "2026-12-19T08:00:00.000Z";
const time = { locale: "en", nowMs: Date.parse("2026-12-19T10:00:00.000Z") };

describe("index row status", () => {
  it("shows an unindexed profile as inactive with a manual start instruction", () => {
    expect(
      indexRowStatus(t, {
        ...time,
        profile: indexProfile({ lastIndexedAt: undefined }),
        indexing: indexingState(),
        enrichment: enrichmentState(),
      }),
    ).toMatchObject({
      kind: "off",
      text: expect.stringMatching(/^Not indexed · .*Start indexing manually$/),
    });
  });
  it("shows animated indexing and enrichment progress ahead of stale or suspended warnings", () => {
    const input = {
      ...time,
      profile: indexProfile({ isSuspended: true }),
      indexing: indexingState({
        status: "indexing",
        isStale: true,
        progress: 0.3,
        scannedFiles: 12,
        totalFiles: 40,
        currentFile: "Research/Report.md",
      }),
      enrichment: enrichmentState(),
    };

    expect(indexRowStatus(t, input)).toEqual({
      kind: "ok",
      animated: true,
      text: "Indexing · 30% · 12/40 files",
      title: "Indexing · 30% · 12/40 files · Report.md",
    });
    expect(
      indexRowStatus(t, {
        ...input,
        enrichment: enrichmentState({ status: "running", processed: 3, total: 8 }),
      }),
    ).toMatchObject({ kind: "ok", animated: true, text: "Enriching · 3/8" });
  });

  it("keeps paused, pausing, and stopping progress visible without a green dot", () => {
    const input = {
      ...time,
      profile: indexProfile(),
      indexing: indexingState({ status: "paused", chunksEmbedded: 5, chunksTotal: 8 }),
      enrichment: enrichmentState({ processed: 3, total: 8 }),
    };

    const paused = indexRowStatus(t, input);
    expect(paused).toMatchObject({ kind: "off", text: "Paused · 5/8 chunks" });
    expect(paused.animated).toBeFalsy();
    expect(indexRowStatus(t, { ...input, pendingIndexAction: "pausing" })).toMatchObject({
      kind: "off",
      animated: true,
      text: "Pausing · 5/8 chunks",
    });
    expect(indexRowStatus(t, { ...input, pendingEnrichmentAction: "stopping" })).toMatchObject({
      kind: "off",
      animated: true,
      text: "Stopping · 3/8",
    });
  });

  it("combines idle metadata and relative time, adding completion and warning labels in order", () => {
    const input = {
      ...time,
      profile: indexProfile({
        mode: "wholeVault",
        excludeGlobs: ["Archive"],
        indexSizeBytes: 1024,
        indexedFileCount: 9,
        lastIndexedAt,
        indexVersion: REQUIRED_INDEX_VERSION,
      }),
      indexing: indexingState({ phase: "complete", lastIndexedAt }),
      enrichment: enrichmentState({ status: "done", extracted: 3, total: 3 }),
    };
    const elapsed = new Intl.RelativeTimeFormat(time.locale, { style: "short" }).format(-2, "hour");
    const idle = `Whole vault · 1 paths · 1 KB · 9 files · Metadata: 3 extracted, 0 up to date (3 sources) · updated ${elapsed}`;

    expect(indexRowStatus(t, input)).toMatchObject({ kind: "ok", text: `Finished · ${idle}` });
    expect(indexRowStatus(t, { ...input, indexing: { ...input.indexing, isStale: true } })).toEqual(
      {
        kind: "warn",
        text: `Stale index · ${idle}`,
        title: "The index profile changed — run Update to refresh the index.",
      },
    );
    expect(
      indexRowStatus(t, { ...input, profile: { ...input.profile, lastIndexedAt: undefined } }).text,
    ).not.toContain("updated");
    expect(relativeTimeText("en", time.nowMs, "invalid")).toBeUndefined();
    const at = (deltaMs: number) =>
      relativeTimeText("en", time.nowMs, new Date(time.nowMs + deltaMs).toISOString());
    expect(at(-3 * 86_400_000 - 5 * 3_600_000)).toBe("3 days ago");
    expect(at(-119 * 60_000)).toBe("1 hr. ago");
    expect(at(-5 * 60_000)).toBe("5 min. ago");
    expect(at(2 * 3_600_000)).toBe("in 2 hr.");
    expect(at(-200)).toBe("now");
    expect(relativeTimeText("ar", time.nowMs, lastIndexedAt)).toBe(
      new Intl.RelativeTimeFormat("ar", { style: "short" }).format(-2, "hour"),
    );
  });
});
