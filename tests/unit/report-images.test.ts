import { ARTIFACT_LIMITS, MAX_IMAGE_QUERY_CHARS } from "@core/media";
import { extractReportImageRequests } from "@core/research/deepResearch";

describe("report image requests", () => {
  it("strips request fences, admits only the first three valid requests and preserves Markdown boundaries", () => {
    const fence = (body: string) => ["```attest-images", body, "```"].join("\n");
    const longQuery = "q".repeat(MAX_IMAGE_QUERY_CHARS);
    const longTitle = "t".repeat(ARTIFACT_LIMITS.titleLength);
    const examples = [
      {
        markdown: [
          "Before.",
          fence("{invalid"),
          fence(JSON.stringify({ query: "   " })),
          fence(JSON.stringify({ query: longQuery + "q" })),
          fence(JSON.stringify({ query: "a note that reads like a sentence" })),
          fence(JSON.stringify({ query: longQuery, title: longTitle + "t" })),
          fence(JSON.stringify({ query: " blue whale " })),
          fence(JSON.stringify({ query: "humpback whale in the open sea", title: true })),
          fence(JSON.stringify({ query: "gray whale" })),
          "After.",
        ].join("\n"),
        expected: {
          markdown: "Before.\n\nAfter.",
          requests: [
            { query: longQuery, title: longTitle },
            { query: "blue whale" },
            { query: "humpback whale in the open sea" },
          ],
        },
      },
      {
        markdown: [
          "````markdown",
          fence(JSON.stringify({ query: "example only" })),
          "````",
          "> Before.",
          "> ~~~attest-images",
          '> {"query":"sperm whale"}',
          "> ~~~",
          "> After.",
          "```attest-images",
          '{"query":"unclosed request"}',
        ].join("\n"),
        expected: {
          markdown: [
            "````markdown",
            fence(JSON.stringify({ query: "example only" })),
            "````",
            "> Before.",
            ">",
            "> After.",
            "",
          ].join("\n"),
          requests: [{ query: "sperm whale" }],
        },
      },
    ];

    for (const { markdown, expected } of examples) {
      expect(extractReportImageRequests(markdown)).toEqual(expected);
    }
  });
});
