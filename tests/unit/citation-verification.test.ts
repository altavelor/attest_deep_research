import { verifyCitations } from "@application/use-cases/research/strategies/citationVerification";
import type { RetrievedChunk } from "@core/model";
import { plainSourceText } from "@application/use-cases/research/strategies/citationSupport";

function chunk(
  id: string,
  text: string,
  kind: "pdf" | "web" = "pdf",
  title: string = id,
): RetrievedChunk {
  const source =
    kind === "web"
      ? {
          id,
          kind: "web" as const,
          title,
          url: `https://example.com/${id}`,
          snippet: "",
          retrievedAt: "2026-01-01T00:00:00.000Z",
          wasContentFetched: false,
        }
      : { id, kind: "pdf" as const, title, path: `${id}.pdf`, pageNumber: 1 };
  return { id, text, contentHash: id, score: 1, source };
}

const noUrls = { urlToEvidenceId: new Map<string, string>() };

describe("verifyCitations", () => {
  it("passes a claim whose wording overlaps the cited chunk", () => {
    const evidence = [
      chunk("e1", "The caffeine half-life in healthy adults is about five hours on average."),
    ];
    const answer = "The caffeine half-life in healthy adults is about five hours [e1].";
    expect(verifyCitations(answer, evidence, noUrls)).toEqual([]);
  });

  it("ignores a web-reference token that has no evidence to verify against", () => {
    const evidence = [
      chunk("e1", "The document discusses medieval agricultural crop rotation techniques."),
    ];
    const answer =
      "Quarterly revenue grew by forty percent driven by strong cloud subscription sales [web-ref-1].";
    expect(verifyCitations(answer, evidence, noUrls)).toEqual([]);
  });

  it("flags an unsupported url citation written as a Markdown link", () => {
    const evidence = [
      chunk("e1", "The document discusses medieval agricultural crop rotation techniques.", "web"),
    ];
    const answer =
      "Quarterly revenue grew by forty percent driven by strong cloud subscription sales [url:https://example.com/e1](https://example.com/e1).";

    expect(
      verifyCitations(answer, evidence, {
        urlToEvidenceId: new Map([["https://example.com/e1", "e1"]]),
      }),
    ).toEqual(["e1"]);
  });

  it("flags a claim that shares no words with the cited chunk", () => {
    const evidence = [
      chunk("e1", "The document discusses medieval agricultural crop rotation techniques."),
    ];
    const answer =
      "Quarterly revenue grew by forty percent driven by strong cloud subscription sales [e1].";
    expect(verifyCitations(answer, evidence, noUrls)).toEqual(["e1"]);
  });

  it("flags an id with mixed occurrences even when a later one is well-supported", () => {
    const evidence = [
      chunk("e1", "Photosynthesis converts sunlight into chemical energy in plants."),
    ];
    const answer =
      "Quarterly revenue grew by forty percent driven by cloud subscription sales [e1]. Photosynthesis converts sunlight into chemical energy [e1].";
    expect(verifyCitations(answer, evidence, noUrls)).toEqual(["e1"]);
  });

  it("flags an id whose first occurrence is supported and a later one is not", () => {
    const evidence = [
      chunk("e1", "Photosynthesis converts sunlight into chemical energy in plants."),
    ];
    const unrelated =
      "Quarterly revenue grew by forty percent driven by cloud subscription sales, while " +
      "operating margin widened after the reorganisation of the regional distribution network " +
      "and the retirement of two legacy hardware lines during the reporting period";
    const answer = `Photosynthesis converts sunlight into chemical energy [e1]. ${unrelated} [e1].`;
    expect(unrelated.length).toBeGreaterThan(240);
    expect(verifyCitations(answer, evidence, noUrls)).toEqual(["e1"]);
  });

  it("does not flag a well-supported id repeated across neighbouring claims", () => {
    const evidence = [
      chunk(
        "e1",
        "Photosynthesis converts sunlight into chemical energy in plants, and the same " +
          "chloroplasts also release oxygen as a by-product of the reaction.",
      ),
    ];
    const answer = [
      "- Photosynthesis converts sunlight into chemical energy in plants [e1].",
      "- The chloroplasts also release oxygen as a by-product of the reaction [e1].",
    ].join("\n");
    expect(verifyCitations(answer, evidence, noUrls)).toEqual([]);
  });

  it("ignores citations to unknown ids (handled as unknownCitationIds elsewhere)", () => {
    const answer = "Some claim with a dangling citation [missing].";
    expect(verifyCitations(answer, [], noUrls)).toEqual([]);
  });

  it("skips claims too short to judge", () => {
    const evidence = [
      chunk("e1", "A long chunk about quantum entanglement and Bell inequalities."),
    ];
    expect(verifyCitations("As shown [e1].", evidence, noUrls)).toEqual([]);
  });

  it("resolves [url:…] tokens through the url map before checking overlap", () => {
    const evidence = [
      chunk(
        "w1",
        "Solar panels convert photons into electricity via the photovoltaic effect.",
        "web",
      ),
    ];
    const urlToEvidenceId = new Map([["https://example.com/w1", "w1"]]);
    const good =
      "Solar panels convert photons into electricity via the photovoltaic effect [url:https://example.com/w1].";
    const bad = "The treaty was signed in 1648 ending the war [url:https://example.com/w1].";
    expect(verifyCitations(good, evidence, { urlToEvidenceId })).toEqual([]);
    expect(verifyCitations(bad, evidence, { urlToEvidenceId })).toEqual(["w1"]);
  });

  it("ignores evidence ids used only inside Markdown code, links, images, and references", () => {
    const evidence = [
      chunk("evidence-long-id", "The document discusses medieval crop rotation techniques."),
    ];
    const answer = [
      "Unrelated quarterly revenue text `[evidence-long-id]`.",
      "[evidence-long-id](https://example.com) ![evidence-long-id](image.png).",
      "[guide][evidence-long-id].",
      "",
      "[evidence-long-id]: https://example.com/guide",
      "```text",
      "[evidence-long-id]",
      "```",
    ].join("\n");

    expect(verifyCitations(answer, evidence, noUrls)).toEqual([]);
  });

  it("passes a paraphrase that inflects the words of a snippet carrying HTML tags and entities", () => {
    const evidence = [
      chunk(
        "e1",
        "6.2.5 Обозначение &quot;Пешеходный переход&quot; <strong>горизонтальной разметки проезжей части</strong> по ГОСТ 32953.",
      ),
    ];
    const answer =
      "Стандарт требует обозначать переход горизонтальной разметкой проезжей части по ГОСТ 32953 [e1].";
    expect(verifyCitations(answer, evidence, noUrls)).toEqual([]);
  });

  it("counts the source title as support and judges the sentence before the citation only", () => {
    const evidence = [
      chunk("e1", "Menu Home Login Search.", "pdf", "Photosynthesis converts sunlight into energy"),
    ];
    const supported = "Photosynthesis converts sunlight into chemical energy [e1].";
    const masked =
      "Photosynthesis converts sunlight into energy. Quarterly revenue grew by forty percent in cloud sales [e1].";
    expect(verifyCitations(supported, evidence, noUrls)).toEqual([]);
    expect(verifyCitations(masked, evidence, noUrls)).toEqual(["e1"]);
  });

  it("passes a claim at one quarter coverage and flags one below", () => {
    const evidence = [chunk("e1", "alpha")];
    expect(verifyCitations("alpha bravo charlie delta [e1].", evidence, noUrls)).toEqual([]);
    expect(verifyCitations("alpha bravo charlie delta echoes [e1].", evidence, noUrls)).toEqual([
      "e1",
    ]);
  });

  it("does not judge a claim written in another script than its source or a pointer ending with a colon", () => {
    const evidence = [chunk("e1", "SQLite writes changes to a separate write-ahead log file.")];
    const russian = "Изменения дописываются в отдельный файл журнала предзаписи [e1].";
    const pointer = "The full standard is available in the vendor archive here: [e1].";
    expect(verifyCitations(russian, evidence, noUrls)).toEqual([]);
    expect(verifyCitations(pointer, evidence, noUrls)).toEqual([]);
  });

  it("verifies adjacent citations against the same sentence", () => {
    const evidence = [
      chunk("e1", "Photosynthesis converts sunlight into chemical energy in plants."),
      chunk("e2", "Medieval agricultural crop rotation techniques."),
    ];
    const answer = "Photosynthesis converts sunlight into chemical energy [e1] [e2].";
    expect(verifyCitations(answer, evidence, noUrls)).toEqual(["e2"]);
  });

  it("decodes numeric, hexadecimal and named entities and keeps unknown ones", () => {
    expect(plainSourceText("a&#39;b &#x27;c&amp;d&nbsp;e &bogus; &#0; <b>f</b>")).toBe(
      "a'b 'c&d e &bogus;    f ",
    );
  });

  it("judges a citation after a long text by its own sentence only", () => {
    const evidence = [
      chunk("e1", "Photosynthesis converts sunlight into chemical energy in plants."),
    ];
    const prefix = "Unrelated filler sentence about nothing in particular. ".repeat(100);

    expect(
      verifyCitations(
        `${prefix}Photosynthesis converts sunlight into chemical energy [e1].`,
        evidence,
        noUrls,
      ),
    ).toEqual([]);
    expect(
      verifyCitations(
        `${prefix}Quarterly revenue grew by forty percent in cloud sales [e1].`,
        evidence,
        noUrls,
      ),
    ).toEqual(["e1"]);
  });
});
