import {
  excludeNegatedResults,
  parseWebQuery,
  sanitizeWebTerm,
  webQueryFromText,
  webQueryText,
} from "@core/web";

describe("web query terms", () => {
  it("lets only letters, digits, marks, apostrophes, dots and inner hyphens reach a provider", () => {
    const table = [
      ['x OR y (z) "q"', "x or y z q"],
      ["foo -bar intitle:x", "foo bar intitle x"],
      ["AND NOT Android", "and not Android"],
      ["a|b *c ~d ^e [f] {g} <h> =i", "a b c d e f g h i"],
      ["filetype:pdf site:a.com report", "filetype pdf report"],
      ["C++ AT&T C#", "C AT T C"],
      ["well-known x-- -y z-", "well-known x y z"],
      ["'quoted' don’t U.S. ...", "quoted don't U.S."],
      ["привет-мир (тест)", "привет-мир тест"],
      ["e\u0301tude ★ ♥", "\u00e9tude"],
      ["⑴ ½ Ŀ ＯＲ ＮＯＴ ＮＥＡＲ ＡＮＤＮＯＴ", "1 1 2 L or not near andnot"],
    ];
    expect(table.map(([term]) => sanitizeWebTerm(term))).toEqual(table.map(([, clean]) => clean));

    for (const [term] of table) {
      const clean = sanitizeWebTerm(term);
      for (const form of ["NFKC", "NFKD"] as const) {
        const folded = clean.normalize(form);
        expect(folded).not.toMatch(/[(),⁄·]/);
        expect(folded).not.toMatch(/\b(?:AND|OR|NOT|NEAR|ANDNOT)\b/);
      }
    }
  });

  it("sanitises every list, moves site filters and flattens without the excluded terms", () => {
    const query = parseWebQuery({
      all: ['x OR y (z) "q"', "x or y z q", "site:https://A.com/p tariffs"],
      any: ["a b", "c d"],
      phrases: ["hong  kong"],
      not: ["wiki -x", "site:b.com", "***"],
      domains: ["IMF.org", "a.com/path", "imf.org", "a_b.com", "single"],
    });

    expect(query).toEqual({
      all: ["x or y z q", "tariffs"],
      any: ["a b", "c d"],
      phrases: ["hong kong"],
      not: ["wiki x"],
      domains: ["imf.org", "a.com"],
    });
    expect(webQueryText(query!)).toBe(
      "x or y z q tariffs a b c d hong kong site:imf.org site:a.com",
    );
    expect(
      parseWebQuery({
        all: ["x"],
        domains: ["a⑴.com", "ＯＲ.com", "169.254.169.254", "1.2", "0x7f.1"],
      })?.domains,
    ).toEqual(["or.com"]);
    expect(
      parseWebQuery({
        all: ["x"],
        domains: ["127.0.0.1", "x.co⑴", "163.com", "münchen.de", "ＩＭＦ.ORG"],
      })?.domains,
    ).toEqual(["163.com", "münchen.de", "imf.org"]);
    expect(
      parseWebQuery({
        all: ["x site:f.com"],
        domains: ["a.com", "b.com", "c.com", "d.com", "e.com"],
      })?.domains,
    ).toEqual(["a.com", "b.com", "c.com", "d.com", "e.com"]);
    expect(webQueryFromText("x site:a⑴.com site:ＯＲ.com").domains).toEqual(["or.com"]);
    expect(webQueryFromText("foo site:imf.org -bar")).toEqual({
      all: ["foo bar"],
      any: [],
      phrases: [],
      not: [],
      domains: ["imf.org"],
    });
    expect(webQueryText({ ...query!, all: [], phrases: [], domains: [], not: ["e"] })).toBe(
      "a b c d",
    );
  });

  it("removes results whose title or snippet holds a negated whole word", () => {
    const hit = (title: string, snippet = "") => ({ title, snippet });
    const titles = (not: string[], ...results: ReturnType<typeof hit>[]) =>
      excludeNegatedResults(results, not).map((result) => result.title);

    expect(
      titles(
        ["wiki"],
        hit("Everything about Wiki"),
        hit("Wikipedia"),
        hit("Notes", "see the WIKI page"),
        hit("a wiki-style page"),
        hit("Other"),
      ),
    ).toEqual(["Wikipedia", "Other"]);
    expect(titles(["вики"], hit("Все о Вики"), hit("Википедия"))).toEqual(["Википедия"]);
    expect(titles(["维基百科"], hit("关于维基百科"), hit("百科"), hit("维基"))).toEqual([
      "百科",
      "维基",
    ]);
    expect(titles(["ab", "ox"], hit("ab ox"))).toEqual(["ab ox"]);
    expect(titles(["wiki", "ｗｉｋｉ"], hit("ＷＩＫＩ page"), hit("Wiki"), hit("Wikis"))).toEqual([
      "Wikis",
    ]);
    expect(titles(["ｗｉｋｉ"], hit("Wiki page"))).toEqual([]);
    expect(
      titles(
        ["cafe", "box"],
        hit("cafe\u0301 society"),
        hit("Cafe society"),
        hit("box\u0301 set"),
        hit("x\u0301box"),
        hit("a Box"),
      ),
    ).toEqual(["cafe\u0301 society", "box\u0301 set", "x\u0301box"]);
    expect(titles(["new york"], hit("New  York news"), hit("Newark"))).toEqual(["Newark"]);
    expect(titles([], hit("kept"))).toEqual(["kept"]);
  });
});
