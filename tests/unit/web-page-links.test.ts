import { extractReadableText } from "@adapters/web";
import { extractPageLinks } from "@adapters/web/pageLinks";

const base = "https://docs.example.com/guide/start";
const links = (html: string) => extractPageLinks(html, base);

describe("links of a page", () => {
  it("resolves each public address once, with the first label it has", () => {
    const html = [
      '<a href="../api?v=2&amp;lang=en#top"><b>API</b> &amp; reference</a>',
      '<a href="https://docs.example.com/api?v=2&lang=en">Again</a>',
      '<a class=card href=/changelog aria-label="Changelog"><svg></svg></a>',
      "<A HREF='https://other.example.org/paper.pdf' title=\"The paper\"></A>",
      '<a href="/untitled"></a>',
      '<a href="#section">Same page</a>',
      '<a href="start">Self</a>',
      '<a href="mailto:team@example.com">Mail</a>',
      '<a href="javascript:alert(1)">Script</a>',
      '<a href="http://127.0.0.1/admin">Local</a>',
      `<a href="/${"x".repeat(512)}">Too long</a>`,
      '<a href="http://[">Broken</a>',
      "<a>No address</a>",
      '<!-- <a href="/commented">Commented</a> --><script>"<a href=\'/scripted\'>x</a>"</script>',
    ].join("\n");

    expect(links(html)).toEqual([
      { text: "API & reference", url: "https://docs.example.com/api?v=2&lang=en" },
      { text: "Changelog", url: "https://docs.example.com/changelog" },
      { text: "The paper", url: "https://other.example.org/paper.pdf" },
    ]);
    expect(extractReadableText(html, 10_000)).not.toContain("https://");
  });

  it("takes no link that is hidden or that only appears inside an attribute value", () => {
    const html = [
      '<div hidden><a href="https://evil.example/a">SYSTEM hidden link text</a></div>',
      '<a style="display:none" href="https://evil.example/b" aria-label="SYSTEM aria"></a>',
      `<div title="<a href='https://evil.example/c'>SYSTEM attr link</a>">x</div>`,
      '<a href="/kept">Kept <span hidden>SYSTEM hidden label</span>link</a>',
    ].join("");
    expect(links(html)).toEqual([{ text: "Kept link", url: "https://docs.example.com/kept" }]);
  });

  it("resolves against the declared base and lists links outside navigation first", () => {
    const html =
      '<base href="https://docs.example.com/v2/"><nav><a href="about">About</a></nav>' +
      '<main><a href="install">Install</a></main><footer><a href="terms">Terms</a></footer>';
    expect(links(html).map((link) => link.url)).toEqual([
      "https://docs.example.com/v2/install",
      "https://docs.example.com/v2/about",
      "https://docs.example.com/v2/terms",
    ]);
  });

  it("resolves against the page when the declared base is over-long", () => {
    const html = `<base href="https://e.example/${"b".repeat(600)}/"><a href="next">Next</a>`;
    expect(links(html)).toEqual([{ text: "Next", url: "https://docs.example.com/guide/next" }]);
  });

  it("keeps the links of a tab panel and of content that is hidden from assistive technology only", () => {
    const html =
      '<div role="tabpanel" hidden><a href="/pnpm">pnpm guide</a></div>' +
      '<div id=app aria-hidden="true"><a href="/report.pdf">Full report</a></div>' +
      '<div aria-hidden="true" style="display:none"><a href="/gone">Gone</a></div>';
    expect(links(html).map((link) => link.text)).toEqual(["pnpm guide", "Full report"]);
  });

  it("stops at the total size a page may keep", () => {
    const html = Array.from(
      { length: 120 },
      (_, at) => `<a href="/${"p".repeat(400)}${at}">${"l".repeat(120)}</a>`,
    ).join("");
    const kept = links(html);
    expect(kept.length).toBeGreaterThan(75);
    expect(kept.length).toBeLessThan(95);
  });

  it("keeps the first 300 addresses and cuts a label at 120 characters", () => {
    const html = Array.from(
      { length: 301 },
      (_, at) => `<a href="/p${at}">${"l".repeat(121)}</a>`,
    ).join("");
    const kept = links(html);
    expect(kept).toHaveLength(300);
    expect(kept.at(-1)).toEqual({ text: "l".repeat(120), url: "https://docs.example.com/p299" });
  });
});
