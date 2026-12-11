import {
  attributeResults,
  planFacetUnion,
  type WebBatchQuery,
  type WebQuery,
  type WebQueryCapabilities,
  type WebSearchStage,
} from "@core/web";

const grouping: WebQueryCapabilities = {
  and: true,
  or: true,
  not: true,
  phrases: true,
  grouping: true,
};
const flat = { ...grouping, grouping: false };

const plain = (...texts: string[]): WebBatchQuery[] => texts.map((text) => ({ text }));

function structured(query: Partial<WebQuery>): WebBatchQuery {
  const full = { all: [], any: [], phrases: [], not: [], domains: [], ...query };
  return { text: [...full.all, ...full.any, ...full.phrases].join(" "), structured: full };
}

describe("planFacetUnion", () => {
  it("unions only the facets a source can OR together without changing what they ask", () => {
    const words = plain("tariffs", "exports", "ports", "customs");
    const phrases = plain("us tariffs", "hong kong", "port traffic", "customs duty");
    const pair = plain("tariffs", "exports");
    const table: Array<
      [WebBatchQuery[], WebQueryCapabilities | undefined, WebSearchStage, number[]]
    > = [
      [words, grouping, "direct", [0, 1, 2, 3]],
      [phrases, grouping, "direct", [0, 1, 2, 3]],
      [words, flat, "direct", [0, 1, 2, 3]],
      [phrases, flat, "direct", []],
      [[...plain("hong kong"), ...pair], flat, "direct", [1, 2]],
      [words, grouping, "refine", []],
      [words, { ...grouping, or: false }, "direct", []],
      [words, undefined, "direct", []],
      [[...plain("tariffs"), structured({ all: ["a"], not: ["b"] })], grouping, "direct", []],
      [[structured({ all: ["a"], phrases: ["b c"] }), ...pair], grouping, "direct", [1, 2]],
      [[structured({ all: ["a"], any: ["b"] }), ...pair], grouping, "direct", [1, 2]],
      [[structured({ domains: ["imf.org"], any: [] }), ...pair], grouping, "direct", [1, 2]],
      [[structured({ all: ["a"], domains: ["imf.org"] }), ...pair], grouping, "direct", [1, 2]],
      [plain("a ｓｉｔｅ：imf.org", "tariffs", "exports"), grouping, "direct", [1, 2]],
      [
        plain(
          "tariffs",
          '"trade war"',
          "jaguar -car",
          "a OR b",
          "x site:gov",
          "exports",
          "a NOT b",
          "a | b",
          "“trade war”",
        ),
        grouping,
        "direct",
        [0, 5],
      ],
      [
        plain("tariffs", "C++", "au:hinton", "jaguar (-car)", "exports"),
        grouping,
        "direct",
        [0, 4],
      ],
      [plain("e-commerce", "war - peace"), grouping, "direct", [0, 1]],
      [
        plain("tariffs", "关税", "かんぜい", "カンゼイ", "ภาษี", "exports"),
        grouping,
        "direct",
        [0, 5],
      ],
      [[...pair, ...plain("тарифы"), structured({ all: ["порты"] })], grouping, "direct", [0, 1]],
    ];

    expect(
      table.map(([facets, capabilities, stage]) => [
        ...planFacetUnion(facets, capabilities, stage).members,
      ]),
    ).toEqual(table.map(([, , , members]) => members));
    expect(
      planFacetUnion(
        [structured({ all: ["us", "tariffs"], domains: ["imf.org"] }), ...plain("x site:imf.org")],
        grouping,
        "direct",
      ).union,
    ).toEqual({
      all: [],
      any: ["us tariffs", "x"],
      phrases: [],
      not: [],
      domains: ["imf.org"],
    });
  });
});

describe("attributeResults", () => {
  it("gives each result to the facet it shares most words with, else to the first", () => {
    const facets = plain("trade tariffs", "trade re-exports volume");
    const hit = (title: string, snippet = "", url = "https://x.dev/") => ({ title, snippet, url });

    expect(
      attributeResults(
        [
          hit("New TARIFFS announced"),
          hit("Port report", "re-exports rose"),
          hit("Report", "", "https://x.dev/volume"),
          hit("World trade"),
          hit("Weather today"),
        ],
        facets,
      ),
    ).toEqual([0, 1, 1, 0, 0]);
  });
});
