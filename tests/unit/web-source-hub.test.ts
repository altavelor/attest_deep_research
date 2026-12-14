import { WEB_SOURCE_CATALOG, WebQuery, WebSourceProfile, webQueryText } from "@core/web";
import { AttestError } from "@core/errors";
import { createWebSearchSources, HttpWebSearchSource, WEB_SOURCE_DEFINITIONS } from "@adapters/web";
import type { WebSearchOptions } from "@application/ports";
import {
  DEFAULT_SETTINGS,
  getWebSourceProfile,
  isWebSourceConfigured,
  readSettings,
  upsertWebSourceProfile,
} from "@adapters/settings";

const CREDENTIALS: Record<string, string> = {
  apiKey: "test-key",
  engineId: "test-cx",
  baseUrl: "https://searx.example.org",
};

interface DefinitionFixture {
  urlIncludes: string[];

  body: string;
  expected: { title: string; url: string; snippet?: string; text?: string };
}

const FIXTURES: Record<string, DefinitionFixture> = {
  brave: {
    urlIncludes: ["api.search.brave.com", "q=obsidian%20plugins"],
    body: JSON.stringify({
      web: { results: [{ title: "Brave hit", url: "https://a.dev/", description: "desc" }] },
    }),
    expected: { title: "Brave hit", url: "https://a.dev/", snippet: "desc" },
  },
  "google-cse": {
    urlIncludes: ["customsearch/v1", "key=test-key", "cx=test-cx"],
    body: JSON.stringify({
      items: [{ title: "CSE hit", link: "https://b.dev/", snippet: "desc" }],
    }),
    expected: { title: "CSE hit", url: "https://b.dev/", snippet: "desc" },
  },
  serper: {
    urlIncludes: ["google.serper.dev/search"],
    body: JSON.stringify({
      organic: [{ title: "Serper hit", link: "https://c.dev/", snippet: "desc" }],
    }),
    expected: { title: "Serper hit", url: "https://c.dev/", snippet: "desc" },
  },
  tavily: {
    urlIncludes: ["api.tavily.com/search"],
    body: JSON.stringify({
      results: [
        { title: "Tavily hit", url: "https://e.dev/", content: "full text\n![logo](/logo.png)" },
      ],
    }),
    expected: { title: "Tavily hit", url: "https://e.dev/", text: "full text" },
  },
  exa: {
    urlIncludes: ["api.exa.ai/search"],
    body: JSON.stringify({
      results: [
        { title: "Exa hit", url: "https://f.dev/", text: "full text\n[A](/a)\n[B](/b)\n[C](/c)" },
      ],
    }),
    expected: { title: "Exa hit", url: "https://f.dev/", text: "full text" },
  },
  jina: {
    urlIncludes: ["s.jina.ai", "q=obsidian%20plugins"],
    body: JSON.stringify({
      data: [{ title: "Jina hit", url: "https://g.dev/", description: "desc" }],
    }),
    expected: { title: "Jina hit", url: "https://g.dev/", snippet: "desc" },
  },
  firecrawl: {
    urlIncludes: ["api.firecrawl.dev/v1/search"],
    body: JSON.stringify({
      data: [
        {
          title: "Firecrawl hit",
          url: "https://h.dev/",
          description: "desc",
          markdown: "# md\n![diagram](/diagram.png)\n[A](/a)\n[B](/b)\n[C](/c)",
        },
      ],
    }),
    expected: { title: "Firecrawl hit", url: "https://h.dev/", text: "# md" },
  },
  arxiv: {
    urlIncludes: ["export.arxiv.org/api/query", "all%3Aobsidian%20plugins"],
    body: `<feed><entry><id>https://arxiv.org/abs/1234.5678</id><title>Paper
      title</title><summary>Abstract &amp; more.</summary></entry></feed>`,
    expected: {
      title: "Paper title",
      url: "https://arxiv.org/abs/1234.5678",
      snippet: "Abstract & more.",
    },
  },
  "semantic-scholar": {
    urlIncludes: ["api.semanticscholar.org/graph/v1/paper/search"],
    body: JSON.stringify({
      data: [{ title: "S2 paper", url: "https://s2.dev/p", abstract: "abs", year: 2024 }],
    }),
    expected: { title: "S2 paper (2024)", url: "https://s2.dev/p", snippet: "abs" },
  },
  openalex: {
    urlIncludes: ["api.openalex.org/works", "search=obsidian"],
    body: JSON.stringify({
      results: [
        {
          display_name: "OA work",
          publication_year: 2023,
          primary_location: {
            landing_page_url: "https://j.dev/w",
            source: { display_name: "Journal" },
          },
        },
      ],
    }),
    expected: { title: "OA work (2023)", url: "https://j.dev/w", snippet: "Journal" },
  },
  "europe-pmc": {
    urlIncludes: ["ebi.ac.uk/europepmc", "format=json"],
    body: JSON.stringify({
      resultList: {
        result: [
          {
            title: "PMC paper",
            source: "MED",
            id: "42",
            authorString: "Doe J.",
            journalTitle: "Cell",
            pubYear: "2022",
          },
        ],
      },
    }),
    expected: {
      title: "PMC paper",
      url: "https://europepmc.org/article/MED/42",
      snippet: "Doe J. · Cell · 2022",
    },
  },
  wikipedia: {
    urlIncludes: ["en.wikipedia.org/w/api.php", "list=search"],
    body: JSON.stringify({
      query: {
        search: [{ title: "Obsidian (software)", snippet: 'note <span class="x">app</span>' }],
      },
    }),
    expected: {
      title: "Obsidian (software)",
      url: "https://en.wikipedia.org/wiki/Obsidian_(software)",
      snippet: "note app",
    },
  },
  github: {
    urlIncludes: ["api.github.com/search/repositories"],
    body: JSON.stringify({
      items: [
        {
          full_name: "org/repo",
          html_url: "https://github.com/org/repo",
          description: "desc",
          stargazers_count: 12,
        },
      ],
    }),
    expected: { title: "org/repo ★12", url: "https://github.com/org/repo", snippet: "desc" },
  },
  stackexchange: {
    urlIncludes: ["api.stackexchange.com/2.3/search/advanced", "site=stackoverflow"],
    body: JSON.stringify({
      items: [
        {
          title: "How to &quot;plugin&quot;?",
          link: "https://stackoverflow.com/q/1",
          answer_count: 3,
          is_answered: true,
          score: 7,
        },
      ],
    }),
    expected: {
      title: 'How to "plugin"?',
      url: "https://stackoverflow.com/q/1",
      snippet: "3 answers · accepted answer · score 7",
    },
  },
  hackernews: {
    urlIncludes: ["hn.algolia.com/api/v1/search", "tags=story"],
    body: JSON.stringify({
      hits: [
        { title: "HN story", url: "https://k.dev/", objectID: "99", points: 5, num_comments: 2 },
      ],
    }),
    expected: {
      title: "HN story",
      url: "https://k.dev/",
      snippet: "5 points · 2 comments · https://news.ycombinator.com/item?id=99",
    },
  },
  newsapi: {
    urlIncludes: ["newsapi.org/v2/everything"],
    body: JSON.stringify({
      articles: [
        {
          title: "News hit",
          url: "https://l.dev/n",
          description: "desc",
          source: { name: "Wire" },
          publishedAt: "2026-07-01T10:00:00Z",
        },
      ],
    }),
    expected: { title: "News hit", url: "https://l.dev/n", snippet: "desc · Wire · 2026-07-01" },
  },
};

function jsonResponse(body: string, init?: ResponseInit): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function sourceFor(id: string, fetchMock: typeof fetch): HttpWebSearchSource {
  const definition = WEB_SOURCE_DEFINITIONS.find((entry) => entry.descriptor.id === id);
  if (!definition) throw new Error(`No definition: ${id}`);
  return new HttpWebSearchSource(definition, {
    credentials: CREDENTIALS,
    fetch: fetchMock,
    now: () => new Date("2026-07-02T00:00:00Z"),
  });
}

describe("web source definitions", () => {
  it("covers every search-capable catalog entry with a definition and vice versa", () => {
    const searchCatalogIds = WEB_SOURCE_CATALOG.filter(
      (descriptor) => descriptor.id !== "duckduckgo" && descriptor.capabilities?.search !== false,
    )
      .map((descriptor) => descriptor.id)
      .sort();
    const definitionIds = WEB_SOURCE_DEFINITIONS.map((entry) => entry.descriptor.id).sort();
    expect(definitionIds).toEqual(searchCatalogIds);
    expect(Object.keys(FIXTURES).sort()).toEqual(searchCatalogIds);

    const full = { and: true, or: true, not: true, phrases: true, grouping: true };
    const none = { and: false, or: false, not: false, phrases: false, grouping: false };
    const capabilities = {
      arxiv: full,
      brave: { ...full, grouping: false },
      "europe-pmc": full,
      "google-cse": { ...full, and: false, grouping: false },
      newsapi: { ...full, maxChars: 500 },
      openalex: full,
      wikipedia: { ...none, not: true },
    };
    expect(
      Object.fromEntries(
        WEB_SOURCE_CATALOG.flatMap((descriptor) =>
          descriptor.queryCapabilities ? [[descriptor.id, descriptor.queryCapabilities]] : [],
        ),
      ),
    ).toEqual(capabilities);
    expect(
      WEB_SOURCE_DEFINITIONS.filter((entry) => entry.compileQuery)
        .map((entry) => entry.descriptor.id)
        .sort(),
    ).toEqual(Object.keys(capabilities).sort());
  });

  for (const [id, fixture] of Object.entries(FIXTURES)) {
    it(`${id}: builds the request and parses the response`, async () => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(fixture.body));
      const results = await sourceFor(id, fetchMock as typeof fetch).search("obsidian plugins");

      const requestedUrl = String(fetchMock.mock.calls[0]?.[0]);
      for (const fragment of fixture.urlIncludes) {
        expect(requestedUrl).toContain(fragment);
      }

      expect(results).toHaveLength(1);
      const [result] = results;
      expect(result.rank).toBe(1);
      expect(result.query).toBe("obsidian plugins");
      expect(result.source.kind).toBe("web");
      expect(result.source.title).toBe(fixture.expected.title);
      expect(result.source.url).toBe(fixture.expected.url);
      if (fixture.expected.snippet !== undefined) {
        expect(result.source.snippet).toBe(fixture.expected.snippet);
      }
      if (fixture.expected.text !== undefined) {
        expect(result.extractedText).toBe(fixture.expected.text);
        expect(result.source.wasContentFetched).toBe(true);
      }
    });
  }
});

function webQuery(parts: Partial<WebQuery>): WebQuery {
  return { all: [], any: [], phrases: [], not: [], domains: [], ...parts };
}

async function sentRequest(id: string, text: string, options: WebSearchOptions = {}) {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse("{}"));
  await sourceFor(id, fetchMock as typeof fetch).search(text, options);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return {
    params: Object.fromEntries(new URL(url).searchParams),
    body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
  };
}

function sentStructured(id: string, structured: WebQuery) {
  return sentRequest(id, webQueryText(structured), { structured });
}

describe("structured query compilation", () => {
  it("translates one structured query into the syntax of each source", async () => {
    const grouped = webQuery({
      all: ["tariffs", "trade policy"],
      any: ["hong kong", "re-export hub"],
      phrases: ["rules of origin"],
      not: ["opinion"],
      domains: ["wto.org"],
    });
    const singleWords = { ...grouped, any: ["macau", "singapore"] };
    const boolean =
      '(tariffs trade policy) AND ((hong kong) OR (re-export hub)) AND "rules of origin" NOT (opinion)';
    const flat = "tariffs trade policy hong kong re-export hub rules of origin";
    const table: Array<[string, WebQuery, object]> = [
      ["openalex", grouped, { params: { search: boolean } }],
      ["europe-pmc", grouped, { params: { query: boolean } }],
      [
        "arxiv",
        grouped,
        {
          params: {
            search_query:
              '(all:tariffs AND all:trade AND all:policy) AND ((all:hong AND all:kong) OR (all:re-export AND all:hub)) AND all:"rules of origin" ANDNOT all:opinion',
          },
        },
      ],
      [
        "newsapi",
        grouped,
        {
          params: {
            q: '(tariffs AND trade AND policy) AND ((hong AND kong) OR (re-export AND hub)) AND "rules of origin" NOT opinion',
            domains: "wto.org",
          },
        },
      ],
      [
        "brave",
        singleWords,
        {
          params: {
            q: 'tariffs trade policy "rules of origin" macau OR singapore NOT opinion site:wto.org',
          },
        },
      ],
      [
        "brave",
        { ...grouped, not: ["op ed"], domains: [] },
        {
          params: {
            q: 'tariffs trade policy "rules of origin" hong kong re-export hub NOT "op ed"',
          },
        },
      ],
      [
        "brave",
        webQuery({ phrases: ["hong kong"], any: ["Hong Kong", "macau"] }),
        { params: { q: '"hong kong" "Hong Kong" OR macau' } },
      ],
      [
        "google-cse",
        singleWords,
        {
          params: {
            q: 'tariffs trade policy "rules of origin" site:wto.org',
            orTerms: "macau singapore",
            excludeTerms: "opinion",
            exactTerms: "rules of origin",
          },
        },
      ],
      [
        "google-cse",
        webQuery({ all: ["trade"], any: ["hong kong", "macau"], not: ["op ed"] }),
        { params: { q: "trade hong kong macau", excludeTerms: '"op ed"' } },
      ],
      [
        "google-cse",
        webQuery({ any: ["macau", "singapore"], domains: ["wto.org"] }),
        { params: { q: "macau OR singapore site:wto.org" } },
      ],
      ["wikipedia", grouped, { params: { srsearch: `${flat} -opinion` } }],
      ["tavily", grouped, { body: { query: flat, include_domains: ["wto.org"] } }],
      ["exa", grouped, { body: { query: flat } }],
    ];

    for (const [id, structured, expected] of table) {
      await expect(sentStructured(id, structured), id).resolves.toMatchObject(expected);
    }
    expect(
      (await sentStructured("google-cse", webQuery({ any: ["a1", "b2"] }))).params,
    ).not.toHaveProperty("orTerms");
  });

  it("never lets a term act as an operator, whatever syntax the source has", async () => {
    const hostile = "x OR y (z) -w intitle:a title:b";
    const query = webQuery({ all: [hostile], not: [hostile] });
    const plain = "x or y z w intitle a title b";
    const arxivWords = 'x "or" y z w intitle "a" title b'.split(" ").map((word) => `all:${word}`);
    const table: Array<[string, string, string]> = [
      ["brave", "q", `${plain} NOT "${plain}"`],
      ["wikipedia", "srsearch", `${plain} -"${plain}"`],
      ["openalex", "search", `(${plain}) NOT ("${plain}")`],
      ["europe-pmc", "query", `(x "or" y z w intitle a title b) NOT ("${plain}")`],
      ["arxiv", "search_query", `(${arxivWords.join(" AND ")}) ANDNOT all:"${plain}"`],
      [
        "newsapi",
        "q",
        `(x AND "or" AND y AND z AND w AND intitle AND a AND title AND b) NOT "${plain}"`,
      ],
      ["google-cse", "q", plain],
    ];

    for (const [id, param, expected] of table) {
      expect((await sentStructured(id, query)).params[param], id).toBe(expected);
    }
    expect((await sentStructured("google-cse", query)).params.excludeTerms).toBe(`"${plain}"`);
    const hosts = webQuery({ all: ["x"], domains: ["wto.org", "a.com OR b.com"] });
    expect((await sentStructured("brave", hosts)).params.q).toBe("x site:wto.org");
    const twoHosts = webQuery({ all: ["x"], domains: ["wto.org", "imf.org"] });
    expect((await sentStructured("brave", twoHosts)).params.q).toBe("x site:wto.org");
    expect((await sentStructured("newsapi", hosts)).params.domains).toBe("wto.org");
    const mixedCase: Array<[string, string, string, string]> = [
      ["europe-pmc", "query", "salt and not Or And", '(salt "and" "not" "Or" "And")'],
      [
        "arxiv",
        "search_query",
        "Bank Of The West",
        '(all:Bank AND all:"Of" AND all:"The" AND all:West)',
      ],
    ];
    for (const [id, param, term, expected] of mixedCase) {
      expect((await sentStructured(id, webQuery({ all: [term] }))).params[param], id).toBe(
        expected,
      );
    }
  });

  it("shortens a long query by dropping alternatives, then exclusions, never required terms", async () => {
    const word = (letter: string, length: number) => letter.repeat(length);
    const [required, first, second] = [word("a", 150), word("b", 60), word("c", 60)];
    const long = word("d", 220);
    const oversized = word("e", 250);
    const [atLimit, pastLimit] = [word("g", 234), word("g", 235)];
    const table: Array<[string, string, WebQuery, string]> = [
      [
        "openalex",
        "search",
        webQuery({ all: [required], any: [first, second], not: ["x"] }),
        `${required} AND ${first} NOT (x)`,
      ],
      [
        "openalex",
        "search",
        webQuery({ all: [long], any: ["y"], not: ["x", word("f", 20)] }),
        `${long} NOT (x)`,
      ],
      [
        "brave",
        "q",
        webQuery({ all: [oversized], any: ["y"], not: ["x"], domains: ["wto.org"] }),
        `${oversized} site:wto.org`,
      ],
      ["wikipedia", "srsearch", webQuery({ any: [oversized, "y"] }), oversized],
      ["openalex", "search", webQuery({ phrases: [oversized], any: ["y"] }), `"${oversized}"`],
      ["openalex", "search", webQuery({ all: [atLimit], any: ["y"] }), `${atLimit} AND y`],
      ["openalex", "search", webQuery({ all: [pastLimit], any: ["y"] }), pastLimit],
      [
        "newsapi",
        "q",
        webQuery({ all: [required], any: [first, second] }),
        `${required} AND (${first} OR ${second})`,
      ],
      ["google-cse", "orTerms", webQuery({ all: [oversized], any: ["y", "z"] }), "y z"],
      [
        "google-cse",
        "q",
        webQuery({ all: [required], any: [`${first} g`, second] }),
        `${required} ${first} g`,
      ],
    ];

    for (const [id, param, structured, expected] of table) {
      expect((await sentStructured(id, structured)).params[param], id).toBe(expected);
    }

    const keeps = (id: string, any: string[], recency?: "week") =>
      new HttpWebSearchSource(
        WEB_SOURCE_DEFINITIONS.find((entry) => entry.descriptor.id === id)!,
      ).keepsEveryAlternative({ structured: webQuery({ any }), recency });
    const four = ["b", "c", "d", "e"].map((letter) => word(letter, 60));
    const wordy = ["b", "c", "d", "e"].map((letter) => Array(8).fill(`${letter}x`).join(" "));
    expect([
      keeps("openalex", four.slice(0, 2)),
      keeps("openalex", four),
      keeps("newsapi", four),
      keeps("openalex", wordy),
      keeps("arxiv", wordy),
      keeps("google-cse", ["y", "z"]),
      keeps("google-cse", [...four, "z"]),
      keeps("openalex", ["2026", "tariffs", "quotas"]),
      keeps("openalex", ["2026", "tariffs", "quotas"], "week"),
      keeps("tavily", ["y", "z"]),
    ]).toEqual([true, false, true, true, false, true, false, true, false, false]);
  });

  it("compiles only structured queries and applies freshness and site filters first", async () => {
    const plain = "tariffs OR quotas site:wto.org";

    await expect(sentRequest("tavily", plain)).resolves.toMatchObject({
      body: { query: "tariffs OR quotas", include_domains: ["wto.org"] },
    });
    expect((await sentRequest("openalex", plain)).params.search).toBe("tariffs OR quotas");
    expect(
      (await sentStructured("openalex", webQuery({ all: ["tariffs 2026"] }))).params.search,
    ).toBe("(tariffs 2026)");
    const unusable = "cat site:https:// site:*.gov site:a.com,evil.com";
    const { body } = await sentRequest("tavily", unusable);
    expect(body).toMatchObject({ query: "cat" });
    expect(body).not.toHaveProperty("include_domains");
    const fresh: Array<[WebQuery, string]> = [
      [
        webQuery({ all: ["tariffs 2026"], any: ["2026-quotas"], phrases: ["trade today"] }),
        'tariffs AND quotas AND "trade"',
      ],
      [webQuery({ all: ["tariffs", "today"], phrases: ["March 5 2026"] }), "tariffs"],
      [webQuery({ all: ["2025-2026"], not: ["opinion"] }), "2025-2026 NOT (opinion)"],
    ];
    for (const [structured, expected] of fresh) {
      const options: WebSearchOptions = { structured, recency: "week" };
      expect((await sentRequest("openalex", webQueryText(structured), options)).params.search).toBe(
        expected,
      );
    }
  });
});

describe("HttpWebSearchSource", () => {
  it("refuses to search when required credentials are missing", async () => {
    const fetchMock = vi.fn();
    const definition = WEB_SOURCE_DEFINITIONS.find((entry) => entry.descriptor.id === "brave")!;
    const source = new HttpWebSearchSource(definition, { fetch: fetchMock as typeof fetch });

    await expect(source.search("query")).rejects.toMatchObject({
      code: "WEB_SEARCH_FAILED",
      details: { sourceId: "brave", reason: "not-configured" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fingerprints its endpoint host and credentials without exposing a credential value", () => {
    const definitionOf = (id: string) =>
      WEB_SOURCE_DEFINITIONS.find((entry) => entry.descriptor.id === id)!;
    const fingerprint = (id: string, apiKey: string) =>
      new HttpWebSearchSource(definitionOf(id), { credentials: { apiKey } }).cacheFingerprint();

    const base = fingerprint("brave", "secret-key-1");
    expect(base).toBe(fingerprint("brave", "secret-key-1"));
    expect(base).not.toBe(fingerprint("brave", "secret-key-2"));
    expect(base).not.toBe(fingerprint("serper", "secret-key-1"));
    expect(base).not.toContain("secret-key-1");

    const cse = definitionOf("google-cse");
    const pair = (first: [string, string], second: [string, string]) =>
      new HttpWebSearchSource(cse, {
        credentials: { [first[0]]: first[1], [second[0]]: second[1] },
      }).cacheFingerprint();
    expect(pair(["apiKey", "k"], ["engineId", "e"])).toBe(pair(["engineId", "e"], ["apiKey", "k"]));
  });

  it("searches without credentials when all fields are optional", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(JSON.stringify({ hits: [] })));
    const definition = WEB_SOURCE_DEFINITIONS.find(
      (entry) => entry.descriptor.id === "hackernews",
    )!;
    const source = new HttpWebSearchSource(definition, { fetch: fetchMock as typeof fetch });

    await expect(source.search("query")).resolves.toEqual([]);
  });

  it("maps 401, 402 and 429 to machine-readable failure reasons", async () => {
    for (const [status, reason] of [
      [401, "unauthorized"],
      [402, "payment-required"],
      [429, "rate-limited"],
    ] as const) {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse("{}", { status }));
      await expect(
        sourceFor("brave", fetchMock as typeof fetch).search("query"),
      ).rejects.toMatchObject({
        code: "WEB_SEARCH_FAILED",
        details: { reason, status },
      });
    }
  });

  it("wraps malformed payloads as bad-response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse("not json"));
    await expect(
      sourceFor("brave", fetchMock as typeof fetch).search("query"),
    ).rejects.toMatchObject({ details: { reason: "bad-response" } });
  });

  it("drops results without a usable title or absolute URL and applies the limit", async () => {
    const body = JSON.stringify({
      hits: [
        { title: "Keep", url: "https://ok.dev/", objectID: "1" },
        { title: "  ", url: "https://blank-title.dev/", objectID: "2" },
        { title: "Relative", url: "/relative", objectID: "3" },
        { title: "Second keep", url: "https://ok2.dev/", objectID: "4" },
      ],
    });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(body));
    const definition = WEB_SOURCE_DEFINITIONS.find(
      (entry) => entry.descriptor.id === "hackernews",
    )!;
    const source = new HttpWebSearchSource(definition, { fetch: fetchMock as typeof fetch });

    const results = await source.search("query", { limit: 1 });
    expect(results.map((entry) => entry.source.url)).toEqual(["https://ok.dev/"]);
  });

  it("returns [] for an empty query without touching the network", async () => {
    const fetchMock = vi.fn();
    await expect(sourceFor("brave", fetchMock as typeof fetch).search("  ")).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces AttestError instances", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("boom"));
    const error = await sourceFor("brave", fetchMock as typeof fetch)
      .search("query")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AttestError);
  });
});

describe("createWebSearchSources", () => {
  const profile = (overrides: Partial<WebSourceProfile>): WebSourceProfile => ({
    sourceId: "brave",
    activation: "auto",
    credentials: { apiKey: "k" },
    ...overrides,
  });

  it("passes the planner-requested limit through to the source request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(JSON.stringify({ web: { results: [] } })));
    const [source] = createWebSearchSources([profile({})], { fetch: fetchMock as typeof fetch });

    await source.search("query", { limit: 12 });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("count=12");
  });

  it("builds sources only for active, fully configured profiles with their activation", () => {
    const sources = createWebSearchSources([
      profile({}),
      profile({ sourceId: "tavily", activation: "off" }),
      profile({ sourceId: "serper", credentials: {} }),
      profile({ sourceId: "wikipedia", activation: "always", credentials: {} }),
      profile({ sourceId: "unknown-source" }),
    ]);

    expect(sources.map((source) => [source.descriptor.id, source.activation])).toEqual([
      ["brave", "auto"],
      ["wikipedia", "always"],
    ]);
  });
});

describe("web source settings queries", () => {
  it("returns a switched-off blank profile for untouched sources and upserts in place", () => {
    const settings = { webSources: [] as WebSourceProfile[] };

    expect(getWebSourceProfile(settings, "brave")).toEqual({
      sourceId: "brave",
      activation: "off",
      credentials: {},
    });

    upsertWebSourceProfile(settings, {
      sourceId: "brave",
      activation: "off",
      credentials: { apiKey: "k" },
    });
    upsertWebSourceProfile(settings, {
      sourceId: "brave",
      activation: "always",
      credentials: { apiKey: "k2" },
    });

    expect(settings.webSources).toEqual([
      { sourceId: "brave", activation: "always", credentials: { apiKey: "k2" } },
    ]);
  });

  it("reports configured state from required credential completeness", () => {
    const settings = {
      webSources: [{ sourceId: "brave", activation: "off" as const, credentials: { apiKey: "k" } }],
    };
    expect(isWebSourceConfigured(settings, "brave")).toBe(true);
    expect(isWebSourceConfigured(settings, "tavily")).toBe(false);

    expect(isWebSourceConfigured(settings, "wikipedia")).toBe(true);
    expect(isWebSourceConfigured(settings, "nope")).toBe(false);
  });
});

describe("default web sources", () => {
  it("enables DuckDuckGo on a clean install so no manual setup is needed", () => {
    expect(DEFAULT_SETTINGS.webSources).toEqual([
      { sourceId: "duckduckgo", activation: "auto", credentials: {} },
    ]);
    expect(readSettings(undefined).webSources).toEqual([
      { sourceId: "duckduckgo", activation: "auto", credentials: {} },
    ]);
  });

  it("keeps DuckDuckGo switched off when a saved configuration disabled it", () => {
    const settings = readSettings({
      ...DEFAULT_SETTINGS,
      webSources: [{ sourceId: "duckduckgo", activation: "off", credentials: {} }],
    });

    expect(settings.webSources).toEqual([
      { sourceId: "duckduckgo", activation: "off", credentials: {} },
    ]);
  });

  it("does not add DuckDuckGo back to a saved configuration that omits it", () => {
    const settings = readSettings({ ...DEFAULT_SETTINGS, webSources: [] });

    expect(settings.webSources).toEqual([]);
  });

  it("hands out copies isolated from both the defaults and the caller's saved objects", () => {
    const first = readSettings(undefined);
    first.webSources[0]!.credentials.apiKey = "leaked";

    expect(DEFAULT_SETTINGS.webSources[0]!.credentials).toEqual({});
    expect(readSettings(undefined).webSources[0]!.credentials).toEqual({});

    const saved = {
      ...DEFAULT_SETTINGS,
      webSources: [{ sourceId: "brave", enabled: true, credentials: { apiKey: "k" } }],
    };
    const settings = readSettings(saved);
    settings.webSources[0]!.credentials.apiKey = "rotated";

    expect(saved.webSources[0]).toEqual({
      sourceId: "brave",
      enabled: true,
      credentials: { apiKey: "k" },
    });
  });
});

describe("settings normalization for web sources", () => {
  it("backfills webSources for settings saved before the hub existed", () => {
    const legacy = { ...DEFAULT_SETTINGS, webSources: undefined } as unknown as Record<
      string,
      unknown
    >;
    const settings = readSettings(legacy);
    expect(settings.webSources).toEqual([]);
  });

  it("migrates legacy duckDuckGoEnabled/duckDuckGoResultLimit into a hub profile", () => {
    const legacy = {
      ...DEFAULT_SETTINGS,
      duckDuckGoEnabled: true,
      duckDuckGoResultLimit: 7,
    } as unknown as Record<string, unknown>;
    delete legacy.webSources;

    const settings = readSettings(legacy);
    expect(settings.webSources).toEqual([
      { sourceId: "duckduckgo", activation: "auto", credentials: {} },
    ]);
    expect("duckDuckGoEnabled" in settings).toBe(false);
    expect("duckDuckGoResultLimit" in settings).toBe(false);
  });

  it("drops unknown sources and force-disables incomplete ones", () => {
    const settings = readSettings({
      ...DEFAULT_SETTINGS,
      webSources: [
        { sourceId: "searxng", activation: "auto", credentials: {} },
        { sourceId: "brave", activation: "auto", credentials: {} },
        { sourceId: "brave", activation: "always", credentials: { apiKey: "k", junk: 5 } },
        { sourceId: "arxiv", activation: "auto", credentials: {} },
      ],
    });

    expect(settings.webSources).toEqual([
      { sourceId: "brave", activation: "off", credentials: {} },
      { sourceId: "brave", activation: "always", credentials: { apiKey: "k" } },
      { sourceId: "arxiv", activation: "auto", credentials: {} },
    ]);
  });

  it("migrates the legacy enabled flag into an activation", () => {
    const settings = readSettings({
      ...DEFAULT_SETTINGS,
      webSources: [
        {
          sourceId: "brave",
          enabled: true,
          credentials: { apiKey: "k" },
          imageSearchEnabled: true,
        },
        { sourceId: "tavily", enabled: false, credentials: { apiKey: "t" } },
        { sourceId: "arxiv", credentials: {} },
      ],
    });

    expect(settings.webSources).toEqual([
      {
        sourceId: "brave",
        activation: "auto",
        credentials: { apiKey: "k" },
        imageSearchEnabled: true,
      },
      { sourceId: "tavily", activation: "off", credentials: { apiKey: "t" } },
      { sourceId: "arxiv", activation: "off", credentials: {} },
    ]);
    expect(settings.webSources.some((profile) => "enabled" in profile)).toBe(false);
  });

  it("survives malformed webSources entries instead of failing the whole load", () => {
    const settings = readSettings({
      ...DEFAULT_SETTINGS,
      webSources: [
        null,
        "brave",
        {},
        { sourceId: "brave", enabled: true, credentials: { apiKey: "k" } },
      ],
    });

    expect(settings.webSources).toEqual([
      { sourceId: "brave", activation: "auto", credentials: { apiKey: "k" } },
    ]);
  });

  it("keeps a stored activation and switches off sources with incomplete credentials", () => {
    const settings = readSettings({
      ...DEFAULT_SETTINGS,
      webSources: [
        { sourceId: "brave", activation: "always", enabled: false, credentials: { apiKey: "k" } },
        { sourceId: "tavily", activation: "always", credentials: {} },
        { sourceId: "serper", activation: "nonsense", credentials: { apiKey: "s" } },
      ],
    });

    expect(settings.webSources).toEqual([
      { sourceId: "brave", activation: "always", credentials: { apiKey: "k" } },
      { sourceId: "tavily", activation: "off", credentials: {} },
      { sourceId: "serper", activation: "off", credentials: { apiKey: "s" } },
    ]);
  });
});
