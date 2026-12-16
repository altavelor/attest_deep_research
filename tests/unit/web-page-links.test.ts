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
