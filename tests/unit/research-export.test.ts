import { describe, expect, it } from "vitest";

import { ResearchExportService } from "@application/use-cases/research/deep-research";
import {
  createConversationSourceRegistry,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { serializeResearchExport } from "@core/research/deepResearch";
import { escapeReportHtml } from "@core/research/deepResearch/exportMarkdown";
import { finishedReport, MemoryResearchNotes } from "../support/deepResearch";
import {
  markdownSource,
  mcpWebSource,
  metricsArtifact,
  retrieved,
  webSource,
} from "../support/factories";

function exporter(notes: MemoryResearchNotes, title: string) {
  return new ResearchExportService({
    writer: notes,
    defaultFolder: () => "Attest/Research/",
    now: () => new Date(2026, 2, 4, 23, 30),
    context: {
      chatId: "chat-1",
      researchId: "research-1",
      title,
      registry: createConversationSourceRegistry(),
    },
  });
}

function exportedBody(markdown: string): string {
  const text = serializeResearchExport({
    report: finishedReport(markdown),
    chatId: "chat-1",
    researchId: "research-1",
    sources: new Map([["source-1", { ...markdownSource("Notes/a.md"), title: "A" }]]),
  });
  return text.slice(text.indexOf("---\n\n") + 5, -1);
}

describe("research export", () => {
  it("never replaces a note, numbers taken names and keeps exports inside the vault", async () => {
    const notes = new MemoryResearchNotes();
    notes.files.set("Attest/Research/Tides - 2026-03-04.md", "mine");
    notes.raced.add("Attest/Research/Tides - 2026-03-04 (2).md");
    const service = exporter(notes, "../.Tides/\n");

    await expect(service.export(finishedReport("Body"))).resolves.toEqual({
      path: "Attest/Research/Tides - 2026-03-04 (3).md",
    });
    expect(notes.files.get("Attest/Research/Tides - 2026-03-04.md")).toBe("mine");
    expect(notes.files.get("Attest/Research/Tides - 2026-03-04 (2).md")).toBe("other writer");
    for (const folder of [
      "../Outside",
      "Notes//Deep",
      "C:/Notes",
      "Notes\\Deep",
      ".attest/chats",
      "a/ .. /b",
      ".attest /x",
      ".obsidian/x",
      "x./y",
    ]) {
      await expect(service.export(finishedReport("Body"), folder)).rejects.toMatchObject({
        details: { reason: "research-export-folder" },
      });
    }
    await expect(service.export(finishedReport("Body"), ".Attest/x")).rejects.toThrow(
      "The export folder leaves the vault or enters a hidden folder: .Attest/x",
    );
  });

  it("writes escaped front matter and links only registry citations by their kind", () => {
    const registered = registerConversationEvidence(
      createConversationSourceRegistry(),
      [
        retrieved("note-chunk", { ...markdownSource("Notes/tides.md"), title: "Tides|]] x" }, "a"),
        retrieved(
          "web-chunk",
          { ...webSource("https://example.org/a b(c)"), title: "Site ](x)" },
          "b",
        ),
        retrieved("bad-chunk", { ...webSource("javascript:alert(1)"), title: "Bad" }, "c"),
        retrieved(
          "code-chunk",
          { ...webSource("https://example.org/?q=`x%%%20"), title: "``<iframe></iframe>` %%" },
          "d",
        ),
        retrieved(
          "disk-chunk",
          { ...markdownSource("attest-file:one/Disk.md"), title: "Disk.md" },
          "e",
        ),
      ],
      "2026-03-04T00:00:00.000Z",
    );
    const id = (chunk: string) => registered.revisionIdByEvidenceId.get(chunk)!;
    const sources = new Map(
      ["note-chunk", "web-chunk", "bad-chunk", "code-chunk", "disk-chunk"].map((chunk) => [
        id(chunk),
        registered.registry.sources
          .flatMap((source) => source.revisions)
          .find((revision) => revision.id === id(chunk))!.chunks[0]!.source,
      ]),
    );
    const text = serializeResearchExport({
      report: finishedReport(
        `A [${id("note-chunk")}] B [${id("web-chunk")}] C [${id("bad-chunk")}] D [unknown-token-1] E [${id("code-chunk")}] F [${id("disk-chunk")}]`,
      ),
      chatId: 'chat"\n---\nevil: 1',
      researchId: "research-1",
      sources,
    });

    expect(text.split("\n").slice(0, 8)).toEqual([
      "---",
      'type: "attest-research-report"',
      'chat_id: "chat\\" --- evil: 1"',
      'research_id: "research-1"',
      'created: "2026-03-04T05:06:07.000Z"',
      'quality: "partial"',
      "---",
      "",
    ]);
    expect(text).toContain("A [[Notes/tides.md|Tides x]] B");
    expect(text).toContain("B [Site \\]\\(x)](https://example.org/a%20b%28c%29) C");
    expect(text).toContain("C Bad D [unknown-token-1]");
    expect(text).toContain("F Disk.md\n");
    expect(text).toContain(
      "E [&#96;&#96;&lt;iframe>&lt;/iframe>&#96; &#37;&#37;](https://example.org/?q=%60x%25%25%20)",
    );
  });

  it("links an MCP source by its claimed address with the server named, or names it as plain text", () => {
    const text = serializeResearchExport({
      report: finishedReport("A [source-1] B [source-2]"),
      chatId: "chat-1",
      researchId: "research-1",
      sources: new Map([
        [
          "source-1",
          mcpWebSource({
            serverName: "C*RM",
            claimedUrl: "https://example.com/p)[go](https://evil.example/ x",
          }),
        ],
        [
          "source-2",
          mcpWebSource({
            serverId: "mcp-9",
            serverName: "[x](https://evil.example)",
            tool: "lookup",
          }),
        ],
      ]),
    });

    expect(text).not.toContain("mcp://");
    expect(text).toContain(
      "](https://example.com/p%29[go]%28https://evil.example/%20x) (MCP: C&#42;RM) B ",
    );
    expect(text).toContain("› lookup");
    expect(text).not.toMatch(/[^\\]\]\(https:\/\/evil/u);
  });

  it("writes block data and its sources where its marker stood and drops other marker lines", async () => {
    const kept = [
      "    %%attest-artifact report-chart-2%%",
      "```\n%%attest-artifact report-chart-3%%\n```",
      "- %%attest-artifact report-chart-4%%",
      "> %%attest-artifact report-chart-5%%",
    ].join("\n\n");
    const notes = new MemoryResearchNotes();
    const markers = [1, 9].map((n) => `%%attest-artifact report-chart-${n}%%`).join("\n\n");
    const registered = registerConversationEvidence(
      createConversationSourceRegistry(),
      [retrieved("chunk", { ...markdownSource("Notes/rates.md"), title: "Rates <b>" }, "16.62")],
      "2026-03-04T00:00:00.000Z",
    );
    const citationIds = [registered.revisionIdByEvidenceId.get("chunk")!, "source-9:revision-9"];

    const { path } = await new ResearchExportService({
      writer: notes,
      defaultFolder: () => "Attest",
      now: () => new Date(2026, 2, 4),
      context: {
        chatId: "chat-1",
        researchId: "research-1",
        title: "Rates",
        registry: registered.registry,
        artifacts: [{ ...metricsArtifact("report-chart-1"), citationIds }],
      },
    }).export(finishedReport(`Before.\n\n${markers}\n\nAfter.\n\n${kept}`));

    const block = "**Key rate**\n\n- Now: 16.62\n\n[[Notes/rates.md|Rates &lt;b>]]";
    expect(notes.files.get(path)).toContain(`---\n\nBefore.\n\n${block}\n\nAfter.\n\n${kept}\n`);
  });

  it("neutralises active markup outside code", () => {
    const rows = [
      ["![[Secret.md]]", "[[Secret.md]]"],
      ["![pixel](https://t.example/p.png)", "[pixel](https://t.example/p.png)"],
      [
        "[run](obsidian://open?vault=x) [f](file:///etc) [j](javascript:alert)",
        "[run]\\(obsidian://open?vault=x) [f]\\(file:///etc) [j]\\(javascript:alert)",
      ],
      ["[a [b] c](obsidian://x)", "[a [b] c]\\(obsidian://x)"],
      ["[x][r]\n\n[r]: file:///etc/passwd", "[x][r]\n\n\\[r]: file:///etc/passwd"],
      ["> [r]: obsidian://x", "> \\[r]: obsidian://x"],
      ["[w]: https://example.org", "[w]: https://example.org"],
      ["[a\\]b]: file:///x", "\\[a\\]b]: file:///x"],
      ["!![[a]] !![b](https://e.test)", "[[a]] [b](https://e.test)"],
      [`[${"\\".repeat(40)}`, `[${"\\".repeat(40)}`],
      ["!".repeat(20_000), "!".repeat(20_000)],
      ["[m]:\n  obsidian://next-line", "\\[m]:\n  obsidian://next-line"],
      ["[e\\\\](obsidian://x)", "[e\\\\]\\(obsidian://x)"],
      ["Claim [source-1](2019)", "Claim [[Notes/a.md|A]]\\(2019)"],
      ["<https://example.org> <obsidian://x>", "<https://example.org> &lt;obsidian://x>"],
      ["> ```dataviewjs\n> app\n> ```", "> ```text\n> app\n> ```"],
      ["- > 1. ~~~dataview\n  x\n  ~~~", "- > 1. ~~~text\n  x\n  ~~~"],
      ["- ```ts\n  ![[a]]\n  ```", "- ```ts\n  ![[a]]\n  ```"],
      ["[ok](https://example.org)", "[ok](https://example.org)"],
      [
        "<img src=x onerror=y> </div> <!-- c -->",
        "&lt;img src=x onerror=y> &lt;/div> &lt;!-- c -->",
      ],
      ["```dataviewjs\napp.vault\n```", "```text\napp.vault\n```"],
      ["~~~tp\n<% x %>\n~~~", "~~~text\n<% x %>\n~~~"],
      ["```ts\n![[a]] <b>\n```", "```ts\n![[a]] <b>\n```"],
      ["`![[a]] <b>` and <i>", "`![[a]] <b>` and &lt;i>"],
    ];

    expect(rows.map(([markdown]) => exportedBody(markdown!))).toEqual(
      rows.map(([, expected]) => expected),
    );
  });

  it("leaves a tag live only where the Markdown is code for certain", () => {
    const exempt = [
      "``a ` <b>``",
      "```ls``` then `<b>`",
      "a `\n\n`<b>`",
      "<https://e.test/`> `<b>`",
      "[x](https://e.test) `<b>`",
      "`a | <b>`",
      "- a\n\n  ```\n  <b>\n  ```\n`<b>`",
      "```\n<b>",
    ];
    const escaped = [
      "``<b>`",
      "```ls``` then\n<b>",
      "\\`<b>`",
      "a `\n`<b>`",
      "a `\n    >\n`<b>`",
      "<https://e.test/`> <b> `",
      "[x](https://e.test/`) <b> `",
      "[x][`] <b> `",
      "|a|\n|-|\n| ` | x` <b> `y |",
      "- a\n  ```\n<b>",
      "* a\nb\n  ```\n<b>",
      "a\n2. ```\n   <b>\n   ```",
      "```|x\n---\n<b>\n```",
      "a `\n    ```\n    <b>\n    ```",
      "[x][`] a` <b> `c",
      "|a|b|\n|-|-|\n| ` | ` y` <b> ` |",
      "- a\n\n  ```\n```\n```\n<b>\n```",
      "a\n    ```\n    <b>",
      "  ```\nx\n```\n<b>",
    ];

    expect(exempt.map(exportedBody)).toEqual(exempt);
    expect(escaped.map(exportedBody)).toEqual(
      escaped.map((markdown) => markdown.replaceAll("<b>", "&lt;b>")),
    );
  });

  it("keeps report indented code and escapes what only looks like it", () => {
    const rows = [
      ["    <b>", "    <b>"],
      ["a\n    <b>", "a\n    &lt;b>"],
      ["- a\nb\n\n    <b>", "- a\nb\n\n    &lt;b>"],
      ["``<b>`", "``&lt;b>`"],
    ];

    expect(rows.map(([markdown]) => escapeReportHtml(markdown!))).toEqual(
      rows.map(([, expected]) => expected),
    );
  });
});
