import { parsePageOutcomes, toolCards, type ToolCard } from "@core/agent";

describe("parsePageOutcomes", () => {
  it("reads boolean page outcomes from either envelope and ignores invalid data", () => {
    const pages = [
      {
        ok: true,
        resultId: "r1",
        url: "https://alpha.example",
        finalUrl: "https://redirect.example",
      },
      null,
      { ok: "false", url: "https://ignored.example" },
      { ok: false, resultId: "r2", url: "not-a-url" },
      { ok: false, resultId: 3, url: "https://blocked.example/article" },
      { ok: true, url: "mailto:contact@example.org" },
    ];
    const expected = [
      { ok: true, resultId: "r1", host: "redirect.example" },
      { ok: false, resultId: "r2" },
      { ok: false, host: "blocked.example" },
      { ok: true },
    ];

    for (const [json, outcomes] of [
      [JSON.stringify({ ok: true, pages }), expected],
      [JSON.stringify({ value: { pages } }), expected],
      ['{"pages":[', []],
      ['{"value":{"pages":{}}}', []],
      ["null", []],
      [undefined, []],
    ] as const) {
      expect(parsePageOutcomes(json)).toStrictEqual(outcomes);
    }
  });
});

describe("toolCards", () => {
  it("caps web search query cards and matches each call's state", () => {
    const name = "search_web";
    const args = { queries: ["Alpha", "Beta", null] };
    expect(toolCards({ name, args, status: "pending" })).toEqual([
      { label: "Alpha", state: "loading" },
      { label: "Beta", state: "loading" },
    ]);

    const six = ["A", "B", "C", "D", "E", "F"];
    expect(toolCards({ name, args: { queries: six }, status: "complete" })).toEqual(
      six.map((label) => ({ label, state: "ok" })),
    );
    expect(toolCards({ name, args: { queries: [...six, "G", "H"] }, status: "failed" })).toEqual(
      [...six, "+2"].map((label) => ({ label, state: "failed" })),
    );
    expect(toolCards({ name, args: { query: "Alpha" }, status: "stopped" })).toEqual([
      { label: "Alpha", state: "stopped" },
    ]);
    expect(toolCards({ name: "run_js", args, status: "pending" })).toEqual([]);
  });

  it("keeps page order and uses target and position fallbacks for unnamed pages", () => {
    const name = "fetch_web_page";
    const fetchTargets = ["alpha.example", "blocked.example", "alpha.example"];
    const resultJson = JSON.stringify({
      ok: true,
      pages: [{ ok: true, url: "https://redirect.example" }, { ok: false }, { ok: false }],
    });
    for (const [status, state] of [
      ["pending", "loading"],
      ["stopped", "stopped"],
    ] as const) {
      expect(toolCards({ name, fetchTargets, status, resultJson })).toEqual(
        fetchTargets.map((label) => ({ label, state })),
      );
    }
    expect(
      toolCards({ name, fetchTargets: fetchTargets.slice(0, 2), status: "complete", resultJson }),
    ).toEqual([
      { label: "redirect.example", state: "ok" },
      { label: "blocked.example", state: "failed" },
      { label: "#3", state: "failed" },
    ] satisfies ToolCard[]);
    expect(
      toolCards({ name: "load_web_pages", fetchTargets, status: "failed", resultJson: "{}" }),
    ).toEqual(fetchTargets.map((label) => ({ label, state: "failed" })));
  });
  it("keeps failures attached to their requested page across gaps and malformed rows", () => {
    const args = { resultIds: ["unknown", "a", "b", "c"] };
    const fetchTargets = ["", "alpha.example", "alpha.example", "beta.example"];
    const base = { name: "fetch_web_page", args, fetchTargets, status: "complete" } as const;
    const resultJson = JSON.stringify({
      pages: [
        { ok: false, resultId: "unknown" },
        { invalid: true },
        { ok: false, resultId: "b" },
        { ok: true, resultId: "c", url: "https://beta.example/3" },
      ],
    });

    expect(toolCards({ ...base, resultJson })).toEqual([
      { label: "#1", state: "failed" },
      { label: "alpha.example", state: "failed" },
      { label: "beta.example", state: "ok" },
    ]);
    expect(
      toolCards({ ...base, fetchTargets: ["alpha.example", "beta.example"], resultJson }),
    ).toEqual([
      { label: "#1", state: "failed" },
      { label: "#3", state: "failed" },
      { label: "beta.example", state: "ok" },
    ]);
    expect(toolCards({ ...base, status: "pending" })).toEqual([
      { label: "alpha.example", state: "loading" },
      { label: "alpha.example", state: "loading" },
      { label: "beta.example", state: "loading" },
    ]);

    const reordered = JSON.stringify({
      pages: [
        { ok: false, resultId: "b" },
        { ok: false, resultId: "unrequested" },
      ],
    });
    expect(toolCards({ ...base, resultJson: reordered })).toEqual([
      { label: "alpha.example", state: "failed" },
      { label: "#2", state: "failed" },
    ]);
    const noIds = JSON.stringify({ pages: [null, { ok: true }, { ok: false }, { ok: true }] });
    expect(toolCards({ ...base, resultJson: noIds })).toEqual([
      { label: "alpha.example", state: "ok" },
      { label: "alpha.example", state: "failed" },
      { label: "beta.example", state: "ok" },
    ]);
  });

  it("uses the direct URL target for an unmatched generated ID in an aligned mixed batch", () => {
    const base = {
      name: "load_web_pages",
      args: { resultIds: ["a", "b"], urls: ["https://beta.example/page"] },
      fetchTargets: ["alpha.example", "unavailable.example", "beta.example"],
      status: "complete",
    } as const;
    const unmatched = { ok: false, resultId: "unrequested" };
    const direct = { ok: false, resultId: "registered-beta", url: "invalid-url" };

    expect(
      toolCards({ ...base, resultJson: JSON.stringify({ pages: [unmatched, null, direct] }) }),
    ).toEqual([
      { label: "#1", state: "failed" },
      { label: "beta.example", state: "failed" },
    ]);
    expect(
      toolCards({ ...base, resultJson: JSON.stringify({ pages: [null, null, direct, null] }) }),
    ).toEqual([{ label: "#3", state: "failed" }]);
  });
});
