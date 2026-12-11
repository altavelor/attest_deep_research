import { MAX_TRACKED_WEB_URLS, WebRequestLedger } from "@application/web";

describe("WebRequestLedger", () => {
  it("rolls child records up into the parent and counts only unseen urls", () => {
    const root = new WebRequestLedger();
    const child = new WebRequestLedger(root);

    child.recordSearch();
    child.recordRequest("brave", "queried");
    child.recordRequest("brave", "failed");
    child.recordRequest("exa", "cached");
    root.recordRequest("exa", "queried");

    expect(child.totals()).toEqual({
      searches: 1,
      requests: 2,
      failed: 1,
      cached: 1,
      uniqueUrls: 0,
      bySource: {
        brave: { requests: 2, failed: 1, cached: 0 },
        exa: { requests: 0, failed: 0, cached: 1 },
      },
    });
    expect(root.totals()).toMatchObject({ searches: 1, requests: 3, failed: 1, cached: 1 });
    expect(root.totals().bySource.exa).toEqual({ requests: 1, failed: 0, cached: 1 });

    expect(child.noteUrls(["https://a.test/x/", "https://a.test/x", "https://b.test/"])).toBe(2);
    expect(child.noteUrls(["https://a.test/x", "https://c.test/"])).toBe(1);
    expect(root.noteUrls(["https://c.test/"])).toBe(0);
    expect(root.totals().uniqueUrls).toBe(3);

    const bounded = new WebRequestLedger();
    const urls = Array.from({ length: MAX_TRACKED_WEB_URLS + 1 }, (_, i) => `https://h.test/${i}`);
    expect(bounded.noteUrls(urls)).toBe(MAX_TRACKED_WEB_URLS + 1);
    expect(bounded.noteUrls([urls[0]])).toBe(0);
    expect(bounded.noteUrls([urls[MAX_TRACKED_WEB_URLS]])).toBe(1);
  });
});
