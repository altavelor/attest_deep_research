import { describe, expect, it } from "vitest";
import { expandShortWebCitations, resolveArtifactCitations } from "@application/sources";
import { isCalloutMarker } from "@core/research";
import { tidyRemovedCitations } from "@application/sources/removedCitationTidy";
import { stripRenderedCitationIds } from "@apps/obsidian/ui/chat/citations/citationText";
import {
  citationOccurrencesFromText,
  citationIdsFromText,
  normalizeCitationTokens,
  removeUnknownCitationTokens,
} from "@application/use-cases/research/strategies/citations";
import { metricsArtifact, retrieved, webSource } from "../support/factories";

describe("citationIdsFromText", () => {
  it("extracts bracketed tokens verbatim", () => {
    const ids = citationIdsFromText("Claim [web:abc] and [doc:1] cite [web:abc].");
    expect([...ids].sort()).toEqual(["doc:1", "web:abc"]);
  });

  it("ignores tokens used only by Markdown code, links, images, and references", () => {
    const text = [
      "Real [source-real]. Code `[source-code]` and [source-link](https://example.com).",
      "![source-image](image.png) [guide][source-reference].",
      "",
      "[source-reference]: https://example.com/guide",
      "```text",
      "[source-fenced]",
      "```",
    ].join("\n");

    expect([...citationIdsFromText(text, new Set(["source-real"]))]).toEqual(["source-real"]);
  });
});

describe("citationOccurrencesFromText", () => {
  it("returns every bracket token with its original offset", () => {
    expect(citationOccurrencesFromText("First [source-a], then [source-a].")).toEqual([
      { label: "source-a", index: 6 },
      { label: "source-a", index: 23 },
    ]);
  });
});

describe("removeUnknownCitationTokens", () => {
  it("removes invented handles without damaging Markdown constructs", () => {
    const text =
      "Unknown [invented-source]. [documentation](https://example.com) ![illustration](image.png) [reference][target].\n\n[target]: https://example.com";
    expect(removeUnknownCitationTokens(text, new Set())).toBe(
      "Unknown. [documentation](https://example.com) ![illustration](image.png) [reference][target].\n\n[target]: https://example.com",
    );
    const joined = "fake0000\u2060id99";
    expect(removeUnknownCitationTokens(`Unknown [${joined}].`, new Set())).toBe("Unknown.");
    const counted = normalizeCitationTokens(`Unknown [${joined}] [${joined}].`, new Map());
    expect([...counted.ids]).toEqual([joined]);
    expect(counted.collapsedOccurrences).toBe(1);
  });

  it("repairs the punctuation a removed token leaves and nothing else", () => {
    const [a, b] = ["[invented-one]", "[invented-two]"];
    const cases: [string, string][] = [
      [`Fact ${a}.`, "Fact."],
      [`Rules ${a}, ${b}.`, "Rules."],
      [`Claim (${a}).`, "Claim."],
      [`Claim (${a}, ${b}) holds`, "Claim  holds"],
      [`(see ${a})`, "(see)"],
      [`(x, ${a}) and (${a}; y)`, "(x) and (y)"],
      [`one, ${a}, two`, "one, two"],
      [`Done. ${a}.`, "Done."],
      [`| 5 | ${a}, ${b} | c, ${a} |`, "| 5 |  | c  |"],
      [`- ${a}. Next`, "- . Next"],
      [`edit ${a} .env and ${a} ![map](m.png)`, "edit  .env and  ![map](m.png)"],
      [`f( ) , , and \`g( )\` ${a} end`, "f( ) , , and `g( )`  end"],
    ];

    for (const [text, expected] of cases) {
      expect(removeUnknownCitationTokens(text, new Set()), text).toBe(expected);
    }
    expect(tidyRemovedCitations("a [ ] b", [3])).toBe("a  b");
  });

  it("repairs full-width punctuation and keeps the pairs and runs a repair could turn into markup", () => {
    const [a, b] = ["[invented-one]", "[invented-two]"];
    const cases: [string, string][] = [
      [`事实（${a}）。`, "事实。"],
      [`事实 ${a}，${b}。`, "事实。"],
      [`[1](${a}) Wow!(${a})[docs] <(${a})b>`, "[1]() Wow!()[docs] <()b>"],
      [`1,,,${a}.`, "1,,,."],
    ];

    for (const [text, expected] of cases) {
      expect(removeUnknownCitationTokens(text, new Set()), text).toBe(expected);
    }
  });

  it("repairs up to a fixed number of removals and stays linear on hostile runs", () => {
    const fact = `x ${"[invented-one]"}. `;
    expect(removeUnknownCitationTokens(fact.repeat(500), new Set())).toBe("x. ".repeat(500));
    expect(removeUnknownCitationTokens(fact.repeat(501), new Set())).toBe("x . ".repeat(501));
    const commas = ",".repeat(500_000);
    expect(removeUnknownCitationTokens(`${commas}[invented-one].`, new Set())).toBe(`${commas}.`);
  });

  it("never treats a callout marker that opens a blockquote line as a citation", () => {
    const callouts = [
      "> [!note]- Working",
      "> [!summary] Short",
      "> > [!warning]- A",
      "- > [!example]",
    ].join("\n");
    const text = `${callouts}\n\nInline [!warning] stays a token.`;

    expect(removeUnknownCitationTokens(text, new Set())).toBe(
      `${callouts}\n\nInline  stays a token.`,
    );
    expect(stripRenderedCitationIds(text)).toBe(`${callouts}\n\nInline stays a token.`);
    const normalized = normalizeCitationTokens(callouts, new Map());
    expect([...normalized.ids]).toEqual([]);
  });

  it("looks back only a bounded distance for the quote a callout marker opens", () => {
    const deepest = `${">".repeat(64)}[!note]`;
    expect(isCalloutMarker(deepest, 64)).toBe(true);
    expect(isCalloutMarker(`>${deepest}`, 65)).toBe(false);
    expect(isCalloutMarker(`Text\n${deepest}`, 69)).toBe(true);

    const hostile = `${"> ".repeat(50_000)}${"[!a]".repeat(5_000)}`;
    const starts = Array.from({ length: 5_000 }, (_, marker) => 100_000 + marker * 4);
    expect(starts.some((index) => isCalloutMarker(hostile, index))).toBe(false);
  });

  it("preserves citation-shaped text inside inline and fenced code", () => {
    const text = "Use `[invented-source]`.\n\n```text\n[invented-source]\n```";
    expect(removeUnknownCitationTokens(text, new Set())).toBe(text);
    expect(normalizeCitationTokens(text, new Map()).ids.size).toBe(0);
  });

  it("does not collapse repeated known citation ids inside inline and fenced code", () => {
    const text =
      "Use `[web:hash-openai][web:hash-openai]`.\n\n```text\n[web:hash-openai][web:hash-openai]\n```";
    const normalized = normalizeCitationTokens(text, new Map());

    expect(normalized.text).toBe(text);
    expect(normalized.collapsedOccurrences).toBe(0);
  });
});

describe("expandShortWebCitations", () => {
  it("restores a shortened web citation only where one evidence id starts with it", () => {
    const only = `web:a966f8a4${"0".repeat(56)}`;
    const twins = [`web:c0ee01c4${"1".repeat(56)}`, `web:c0ee01c4${"2".repeat(56)}`];
    const text =
      "A [web:a966f8a4][web:c0ee01c4] B [web:a966f8] C [web:ffffffff] D `[web:a966f8a4]`";

    expect(expandShortWebCitations(text, [only, ...twins])).toBe(
      `A [${only}][web:c0ee01c4] B [web:a966f8] C [web:ffffffff] D \`[web:a966f8a4]\``,
    );
    const byUrl = new Map([["https://example.com/", "source-1:revision-1"]]);
    expect(
      normalizeCitationTokens("E [web:a966f8a4]", new Map([["https://example.com/", only]])).ids,
    ).toEqual(new Set([only]));
    expect(normalizeCitationTokens("F [web:a966f8a4]", byUrl, { evidenceIds: [only] }).ids).toEqual(
      new Set([only]),
    );
  });
});

describe("citations of page fragment ids", () => {
  it("reads the fragment id of a known page as its citation and leaves an unknown one to removal", () => {
    const page = `web:a966f8a4${"0".repeat(56)}`;
    const unknown = `web:${"b".repeat(64)}`;
    const text = `A [${page}#1200] B [web:a966f8a4#0] C [${unknown}#0] D \`[${page}#1200]\``;

    const { text: normalized } = normalizeCitationTokens(text, new Map(), { evidenceIds: [page] });

    expect(removeUnknownCitationTokens(normalized, new Set([page]))).toBe(
      `A [${page}] B [${page}] C  D \`[${page}#1200]\``,
    );
  });
});

describe("resolveArtifactCitations", () => {
  it("reads the ids of a block by the rules of the answer text and keeps the unmatched ones", () => {
    const id = `web:a966f8a4${"0".repeat(56)}`;
    const page = "https://example.com/rate";
    const resolved = resolveArtifactCitations(
      [
        {
          ...metricsArtifact("metrics_1"),
          citationIds: [
            `url:${page}`,
            `[${page}#part]`,
            ` [ url:HTTPS://EXAMPLE.com:443/rate ] `,
            "web:a966f8a4",
            "[source-1:revision-2]",
            "url:https://example.com/unseen",
          ],
        },
      ],
      [retrieved(id, webSource(page), "16.62")],
    );

    expect(resolved[0]).toMatchObject({
      citationIds: [id, "source-1:revision-2", "url:https://example.com/unseen"],
    });
  });
});

describe("normalizeCitationTokens", () => {
  const urlToEvidenceId = new Map<string, string>([
    ["https://openai.com/pricing", "web:hash-openai"],
    ["https://ai.google.dev/pricing", "web:hash-gemini"],
  ]);

  it("rewrites [url:...] tokens into the registered evidence id", () => {
    const { text, ids, webReferences } = normalizeCitationTokens(
      "GPT-4o is $2.50/1M [url:https://openai.com/pricing].",
      urlToEvidenceId,
    );
    expect(text).toBe("GPT-4o is $2.50/1M [web:hash-openai].");
    expect([...ids]).toEqual(["web:hash-openai"]);
    expect(webReferences).toEqual([]);
  });

  it("canonicalizes the cited URL before lookup (drops fragment, default port)", () => {
    const { ids } = normalizeCitationTokens(
      "see [url:https://openai.com:443/pricing#plans]",
      urlToEvidenceId,
    );
    expect([...ids]).toEqual(["web:hash-openai"]);
  });

  it("resolves a mix of url tokens and evidence-id tokens in one answer", () => {
    const { text, ids } = normalizeCitationTokens(
      "Web says X [url:https://openai.com/pricing] and the vault says Y [web:hash-gemini].",
      urlToEvidenceId,
    );
    expect(text).toBe("Web says X [web:hash-openai] and the vault says Y [web:hash-gemini].");
    expect([...ids].sort()).toEqual(["web:hash-gemini", "web:hash-openai"]);
  });

  it("collapses a link and an evidence id for the same source into one token", () => {
    const { text, collapsedOccurrences, collapsedByLabel } = normalizeCitationTokens(
      "Claim [url:https://openai.com/pricing] [web:hash-openai] holds.",
      urlToEvidenceId,
    );
    expect(text).toBe("Claim [web:hash-openai] holds.");
    expect(collapsedOccurrences).toBe(1);
    expect(collapsedByLabel).toEqual({ "web:hash-openai": 1 });
  });

  it("keeps two pages of one domain as two distinct sources", () => {
    const index = new Map<string, string>([
      ["https://example.com/a", "web:a"],
      ["https://example.com/b", "web:b"],
    ]);
    const { text, ids } = normalizeCitationTokens(
      "First [url:https://example.com/a][url:https://example.com/b] second.",
      index,
    );
    expect(text).toBe("First [web:a][web:b] second.");
    expect([...ids].sort()).toEqual(["web:a", "web:b"]);
  });

  it("leaves a reference-style link whose definition is missing untouched", () => {
    const { text, ids } = normalizeCitationTokens(
      "Claim [source-1:revision-1][ref] holds.",
      urlToEvidenceId,
    );
    expect(text).toBe("Claim [source-1:revision-1][ref] holds.");
    expect([...ids]).toEqual([]);
  });

  it("turns a cited page without evidence into a numbered web reference", () => {
    const { text, ids, webReferences } = normalizeCitationTokens(
      "per [url:https://example.com/unseen] and again [url:https://example.com/unseen]",
      urlToEvidenceId,
    );
    expect(text).toBe("per [web-ref-1] and again [web-ref-1]");
    expect(webReferences).toEqual([{ id: "web-ref-1", url: "https://example.com/unseen" }]);
    expect([...ids]).toEqual([]);
  });

  it("drops the link destination of a url handle, even with nested parentheses", () => {
    const wiki = "https://en.wikipedia.org/wiki/Mercury_(planet)";
    const index = new Map<string, string>([[wiki, "web:hash-mercury"]]);
    const { text, ids } = normalizeCitationTokens(`See [url:${wiki}](${wiki}).`, index);
    expect(text).toBe("See [web:hash-mercury].");
    expect([...ids]).toEqual(["web:hash-mercury"]);
  });

  it("keeps parenthesised prose that follows a token", () => {
    const { text } = normalizeCitationTokens(
      "Claim [web:hash-gemini](see the appendix) holds.",
      urlToEvidenceId,
    );
    expect(text).toBe("Claim [web:hash-gemini](see the appendix) holds.");
  });

  it("keeps ordinary bracketed prose out of the citations", () => {
    const { text, ids } = normalizeCitationTokens("note [Important note] and [ok]", new Map());
    expect(text).toBe("note [Important note] and [ok]");
    expect(ids.size).toBe(0);
  });

  it("does not mistake a markdown link label for a citation handle", () => {
    const { text, ids } = normalizeCitationTokens(
      "See [example.com/pricing](https://example.com/pricing).",
      urlToEvidenceId,
    );
    expect(text).toBe("See [example.com/pricing](https://example.com/pricing).");
    expect(ids.size).toBe(0);
  });

  it("leaves no link behind for a cited page without evidence written as a link", () => {
    const { text, webReferences } = normalizeCitationTokens(
      "See [url:https://example.com/unseen](https://example.com/unseen).",
      urlToEvidenceId,
    );
    expect(text).toBe("See [web-ref-1].");
    expect(text).not.toContain("https://example.com/unseen)");
    expect(webReferences).toEqual([{ id: "web-ref-1", url: "https://example.com/unseen" }]);
  });

  it("rejects malformed url tokens with diagnostic provenance", () => {
    const { text, ids, webReferences, rejectedTokens } = normalizeCitationTokens(
      "bad [url:not a url] token",
      urlToEvidenceId,
    );
    expect(text).toBe("bad  token");
    expect(ids.size).toBe(0);
    expect(webReferences).toEqual([]);
    expect(rejectedTokens).toEqual(["url:not a url"]);
  });

  it("reports a valid unregistered url rejected by strict mode", () => {
    const normalized = normalizeCitationTokens(
      "Unsupported [url:https://example.com/unseen].",
      urlToEvidenceId,
      { allowUnregisteredWebReferences: false },
    );

    expect(normalized.text).toBe("Unsupported.");
    expect(normalized.rejectedTokens).toEqual(["url:https://example.com/unseen"]);
  });
});
