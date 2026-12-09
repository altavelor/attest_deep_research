import {
  sectionChanges,
  sectionSpans,
} from "@apps/obsidian/ui/diagnostics/report/chat/sectionDelta";

describe("section delta", () => {
  it("cuts a text at its marks and compares the sections by id", () => {
    const text = "head\n\nrules\nkeep\n\ngone\n\ntail";
    const spans = sectionSpans(text, [
      { id: "below", start: -1 },
      { id: "head", start: 0 },
      { id: "rules", start: 6 },
      { id: "dup", start: 6 },
      { id: "late", start: 40 },
      { id: "gone", start: 18 },
      { id: "back", start: 10 },
      { id: "tail", start: 24 },
    ]);

    expect(spans).toEqual([
      { id: "head", text: "head\n\n", chars: 6 },
      { id: "rules", text: "rules\nkeep\n\n", chars: 12 },
      { id: "gone", text: "gone\n\n", chars: 6 },
      { id: "tail", text: "tail", chars: 4 },
    ]);
    expect(sectionSpans(text, undefined)).toBeUndefined();
    expect(sectionSpans(text, [])).toBeUndefined();
    expect(sectionSpans(text, [{ id: "late", start: text.length }])).toBeUndefined();

    const next = [
      { id: "head", text: "head\n\n", chars: 6 },
      { id: "rules", text: "rules\nkeep\nmore\n\n", chars: 17 },
      { id: "tail", text: "tail\n\n", chars: 6 },
      { id: "fresh", text: "fresh\n\nlines\n", chars: 13 },
    ];
    expect(sectionChanges(spans ?? [], next)).toEqual([
      { id: "head", state: "same", chars: 6, added: [] },
      { id: "rules", state: "changed", chars: 17, added: ["more"] },
      { id: "tail", state: "same", chars: 6, added: [] },
      { id: "fresh", state: "new", chars: 13, added: ["fresh", "lines"] },
      { id: "gone", state: "removed", chars: 6, added: [] },
    ]);
    expect(sectionChanges(null, next).map((change) => change.state)).toEqual([
      "new",
      "new",
      "new",
      "new",
    ]);
    expect(sectionChanges(null, next)[1].added).toEqual(["rules", "keep", "more"]);
  });
});
