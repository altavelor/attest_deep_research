import {
  citationTarget,
  formatResearchAnswerAppendBlock,
  formatResearchAnswerNote,
  researchAnswerNotePath,
} from "@application/use-cases/research";
import { ResearchAnswer } from "@core/answer";
import { SourceReference } from "@core/model";
import { separateFollowUpSection } from "@core/research";
import { mcpOrphanSource, mcpWebSource } from "../support/factories";

describe("answer formatter", () => {
  it("formats the final answer with timestamp, question, answer, citations, and follow-ups", () => {
    expect(formatResearchAnswerNote(answer())).toBe(`# Attest Research

**Created:** 2026-05-16T00:00:00.000Z

## Question

How should I use local models?

## Answer

Use local models with citations [1].

## Citations

1. [Research/local.md](Research/local.md)
2. [Example](https://example.com/local)

## Follow-up Questions

1. What should I index next?
`);
  });

  it("moves every listed follow-up into one list, and leaves a section it cannot read whole", () => {
    const followUpQuestions = ["Why A?", "Why B?", "Why C?"];
    const note = (section: string[]) =>
      formatResearchAnswerNote({
        ...answer(),
        answer: ["Body.", "", "**Follow-up questions:**", ...section].join("\n"),
        followUpQuestions,
      });
    const listed = ["1. Why A?", "2. Why B?", "3. Why C?", "4. Why D?", "- **Why E?**"];

    const moved = note([...listed, "", "---", "Closing remark."]);
    const caveat = note([...listed, "", "- Caveat: data ends in 2024."]);
    const intact = note(["Some ideas:", "1. Why A?", "2. Why B?", "3. Why C?"]);
    const wrapped = note(["- Why A?", "- Why B?", "- Why C?", "  and D?"]);

    expect(moved).toContain("## Answer\n\nBody.\n\n---\nClosing remark.\n\n## Citations");
    expect(moved.split("## Follow-up Questions")[1]).toBe(
      "\n\n1. Why A?\n2. Why B?\n3. Why C?\n4. Why D?\n5. Why E?\n",
    );
    expect(caveat).toContain("## Answer\n\nBody.\n\n- Caveat: data ends in 2024.\n\n## Citations");
    expect(caveat.split("## Follow-up Questions")[1]).not.toContain("Caveat");
    for (const whole of [intact, wrapped]) {
      expect(whole).toContain("**Follow-up questions:**");
      expect(whole).not.toContain("## Follow-up Questions");
    }
    const hostile = `follow-up questions${" ".repeat(100_000)}x`;
    expect(separateFollowUpSection(hostile, followUpQuestions).body).toBe(hostile);
  });

  it("turns inline `[url:…]` handles in the answer into clickable links", () => {
    const withUrl: ResearchAnswer = {
      ...answer(),
      answer: "See the source [url:https://example.com/local].",
    };

    expect(formatResearchAnswerNote(withUrl)).toContain(
      "See the source [https://example.com/local](https://example.com/local).",
    );
  });

  it("numbers web references without evidence after the cited sources", () => {
    const withWebReference: ResearchAnswer = {
      ...answer(),
      answer: "Local says X [local-1] and the web says Y [web-ref-1].",
      webReferences: [{ id: "web-ref-1", url: "https://example.com/unseen" }],
    };

    const note = formatResearchAnswerNote(withWebReference);
    expect(note).toContain("Local says X [1] and the web says Y [3].");
    expect(note).toContain("3. [https://example.com/unseen](https://example.com/unseen)");
  });

  it("numbers the canonical answer without applying a second density pass", () => {
    const repeated: ResearchAnswer = {
      ...answer(),
      answer: "First claim [local-1]. Second claim. Read [guide](https://example.com/guide).",
    };

    expect(formatResearchAnswerNote(repeated)).toContain(
      "First claim [1]. Second claim. Read [guide](https://example.com/guide).",
    );
  });

  it("does not renumber a known citation id used by a Markdown reference link", () => {
    const withReferenceLink: ResearchAnswer = {
      ...answer(),
      answer: [
        "Read [guide][local-1]. Claim [local-duplicate].",
        "",
        "[local-1]: https://example.com/guide",
      ].join("\n"),
    };

    expect(formatResearchAnswerNote(withReferenceLink)).toContain(
      ["Read [guide][local-1]. Claim [1].", "", "[local-1]: https://example.com/guide"].join("\n"),
    );
  });

  it("preserves a Markdown reference link when its text matches its known citation id", () => {
    const withMatchingReferenceLink: ResearchAnswer = {
      ...answer(),
      answer: ["Read [local-1][local-1].", "", "[local-1]: https://example.com/guide"].join("\n"),
    };

    expect(formatResearchAnswerNote(withMatchingReferenceLink)).toContain(
      ["Read [local-1][local-1].", "", "[local-1]: https://example.com/guide"].join("\n"),
    );
  });

  it("creates a vault-safe note path from the question and timestamp", () => {
    expect(researchAnswerNotePath(answer())).toBe(
      "Attest/2026-05-16-how-should-i-use-local-models.md",
    );
  });

  it("keeps different revisions of the same source as separate numbered citations", () => {
    const source = webSource("https://example.com/versioned");
    const versioned: ResearchAnswer = {
      ...answer(),
      answer: "Old claim [source-1:revision-1]. New claim [source-1:revision-2].",
      citations: [
        { id: "source-1:revision-1", label: "Example v1", source },
        { id: "source-1:revision-2", label: "Example v2", source },
        { id: "source-1:revision-2", label: "Duplicate v2", source },
      ],
    };

    const note = formatResearchAnswerNote(versioned);
    expect(note).toContain("Old claim [1]. New claim [2].");
    expect(note.split("https://example.com/versioned").length - 1).toBe(2);
  });
  it("degrades an unsafe web citation label and destination instead of emitting a foreign link", () => {
    const hostile: ResearchAnswer = {
      ...answer(),
      answer: "Claim [web-hostile].",
      citations: [
        {
          id: "web-hostile",
          label: "Report",
          source: {
            ...webSource("https://example.com/report"),
            title: "Report](https://evil.example/phish) cover",
          },
        },
      ],
    };

    const note = formatResearchAnswerNote(hostile);
    expect(note).not.toMatch(/[^\\]\]\(https:\/\/evil/u);
    expect(note).toContain("](https://example.com/report)");
  });

  it("names an MCP source by its claimed address or by server and tool, never by its internal address", () => {
    const claimed = mcpWebSource({
      serverName: "C*RM",
      claimedUrl: "https://example.com/p)[go](https://evil.example/ x",
    });
    const unclaimed = mcpWebSource({
      serverId: "mcp-9",
      serverName: "[x](https://evil.example)",
      tool: "lookup",
    });
    const note = formatResearchAnswerNote({
      ...answer(),
      citations: [
        { id: "mcp-1", label: "ignored", source: claimed },
        { id: "mcp-2", label: "ignored", source: unclaimed },
        { id: "mcp-3", label: "ignored", source: mcpOrphanSource({ serverId: "mcp-3" }) },
      ],
    });

    expect(note).not.toContain("mcp://");
    expect([
      citationTarget(claimed),
      citationTarget(unclaimed),
      citationTarget(mcpOrphanSource({ serverId: "mcp-3" })),
    ]).toEqual(["https://example.com/p)[go](https://evil.example/%20x", "", ""]);
    expect(note).toMatch(/\n3\. MCP server\n/u);
    expect(note).toContain(
      "](https://example.com/p%29[go]%28https://evil.example/%20x) (MCP: C&#42;RM)",
    );
    expect(note).toMatch(/\n2\. [^\n[]*› lookup\n/u);
    expect(note).not.toMatch(/[^\\]\]\(https:\/\/evil/u);
  });
});

it("saves and appends the answer without its chart marker lines", () => {
  const marked: ResearchAnswer = {
    ...answer(),
    answer: "Before [local-1].\n\n%%attest-artifact report-chart-1%%\n\nAfter.",
  };

  for (const text of [formatResearchAnswerNote(marked), formatResearchAnswerAppendBlock(marked)]) {
    expect(text).toContain("## Answer\n\nBefore [1].\n\nAfter.\n\n## Citations");
  }
});

it("keeps vault paths with spaces and parentheses clickable in the bibliography", () => {
  const spaced: ResearchAnswer = {
    ...answer(),
    answer: "Note says X [note-1]. Handbook says Y [pdf-1].",
    citations: [
      {
        id: "note-1",
        label: "Meeting Notes/2026 Q1 (draft).md",
        source: {
          id: "note-1",
          kind: "markdown",
          title: "Meeting Notes/2026 Q1 (draft).md",
          path: "Meeting Notes/2026 Q1 (draft).md",
          headingPath: [],
          blockId: "ab12",
        },
      },
      {
        id: "pdf-1",
        label: "Library/Annual Report.pdf",
        source: {
          id: "pdf-1",
          kind: "pdf",
          title: "Annual Report",
          path: "Library/Annual Report.pdf",
          pageNumber: 7,
        },
      },
      {
        id: "disk-1",
        label: "Disk",
        source: {
          id: "disk-1",
          kind: "pdf",
          title: "Disk",
          path: "attest-file:one/Report](x).pdf",
          pageNumber: 2,
        },
      },
    ],
  };

  spaced.artifacts = [
    {
      type: "image-gallery",
      id: "gallery-1",
      images: [
        {
          id: "img_1",
          alt: "Figure",
          sourceUrl: "attest-file:one/Tale.fb2",
          sourceLabel: "Tale.fb2",
          vaultSource: { documentPath: "attest-file:one/Tale.fb2", locator: "binary:a" },
        },
        {
          id: "img_2",
          chatImage: "stored",
          alt: "shot.png",
          sourceUrl: "attachment",
          sourceLabel: "shot.png",
        },
      ],
    },
  ];

  const note = formatResearchAnswerNote(spaced);
  expect(note).toContain("| Figure | Tale.fb2 |");
  expect(note).toContain("| shot.png | Attached image | — |");
  expect(note).toContain("(<Meeting Notes/2026 Q1 (draft).md#^ab12>)");
  expect(note).toContain("(<Library/Annual Report.pdf#page=7>)");
  expect(note).toContain("\n3. Report&#93;(x).pdf p. 2");
});

function answer(): ResearchAnswer {
  return {
    question: "How should I use local models?",
    answer: [
      "Use local models with citations [local-1].",
      "",
      "## Follow-up questions:",
      "",
      "1. What should I index next?",
    ].join("\n"),
    citations: [
      {
        id: "local-1",
        label: "Research/local.md",
        source: markdownSource("Research/local.md"),
      },
      {
        id: "local-duplicate",
        label: "Research/local.md",
        source: markdownSource("Research/local.md"),
      },
      {
        id: "web-1",
        label: "Example",
        source: webSource("https://example.com/local"),
      },
    ],
    followUpQuestions: ["What should I index next?"],
    createdAt: "2026-05-16T00:00:00.000Z",
  };
}

function markdownSource(path: string): SourceReference {
  return {
    id: `source-${path}`,
    kind: "markdown",
    title: path,
    path,
    headingPath: [],
  };
}

function webSource(url: string): SourceReference {
  return {
    id: `source-${url}`,
    kind: "web",
    title: "Example",
    url,
    snippet: "Snippet",
    retrievedAt: "2026-05-16T00:00:00.000Z",
    wasContentFetched: true,
  };
}
