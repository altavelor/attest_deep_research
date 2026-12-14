import { citationReviewMessage } from "@application/use-cases/research/sub-agent/citationReview";
import { toolIntent } from "@core/agent";
import { ageToolResults, buildThinkingResearchMessages } from "@core/research";
import {
  INDEXED_SOURCE_READING_INSTRUCTION,
  branchTaskText,
  splitBranchTask,
} from "@core/research/deepResearch";

const WEB = ["search_web", "fetch_web_page"];
const PAGES = ["search_index", "read_index_chunk"];

function systemText(availableTools: string[], pageScope: "pages" | "vault-and-pages") {
  return String(
    buildThinkingResearchMessages({
      question: "Question",
      requiredTools: [],
      toolContext: { availableTools, pageScope },
    })[0]!.content,
  );
}

describe("consumers of an indexed run's page tools", () => {
  it("says the vault is off without denying search_index in a web-only run", () => {
    const system = systemText([...WEB, ...PAGES], "pages");

    expect(system).toContain(
      "Vault index is OFF: search_index and the other index tools cover only the web pages loaded",
    );
    expect(system).not.toContain("you have no search_index tool");
    expect(system).not.toContain("the local index (search_index)");
    expect(system).not.toContain("## Using the local index");
    expect(system).toContain("Search each point with search_index");
    expect(system).toContain("read around it with read_index_chunk (`before`, `after`)");
    expect(system).not.toContain("find_in_pages");
  });

  it("keeps the vault rules and adds the page rules when both are searched", () => {
    const system = systemText([...WEB, ...PAGES], "vault-and-pages");

    expect(system).toContain("the local index (search_index)");
    expect(system).toContain("## Using the local index");
    expect(system).toContain("a page address in `sourcePath` only raises chosen ones");
  });

  it("points aged search and fetch results at what each index tool takes", () => {
    const search = JSON.stringify({
      ok: true,
      results: [{ resultId: "r", url: "https://example.com", snippet: "s".repeat(2_000) }],
    });
    const fetched = JSON.stringify({
      ok: true,
      pages: [{ ok: true, resultId: "r", url: "https://example.com", head: "h".repeat(2_000) }],
    });

    const outcome = ageToolResults(
      [
        { role: "tool", content: search, toolCallId: "s" },
        { role: "tool", content: fetched, toolCallId: "f" },
      ],
      new Map([
        ["s", { tool: "search_web", round: 1 }],
        ["f", { tool: "fetch_web_page", round: 1 }],
      ]),
      {
        currentRound: 9,
        triggerChars: 1,
        reading: { find: "search_index", read: "read_index_chunk" },
      },
    );

    expect(outcome.replacements.map(({ message }) => JSON.parse(message.content).hint)).toEqual([
      expect.stringContaining("stay readable with search_index / read_index_chunk."),
      "Older page read: the text of pages not marked failed stays readable with search_index, " +
        "or with read_index_chunk and a resultId as chunkId; pages marked failed were not read.",
    ]);
  });

  it("asks a citation review to read with the index tools", () => {
    const url = "https://example.com/a";
    const message = citationReviewMessage(
      `Claim [url:${url}].`,
      {
        evidence: [
          {
            id: "web:a",
            text: "snippet",
            score: 1,
            contentHash: "h",
            source: {
              kind: "web",
              id: "web:a",
              title: "A",
              url,
              snippet: "",
              retrievedAt: "",
              wasContentFetched: false,
            },
          },
        ],
        citations: [],
        provenance: [],
      },
      { find: "search_index", read: "read_index_chunk" },
    );

    expect(message).toContain("read the page with search_index or read_index_chunk.");
  });

  it("composes an indexed branch task that still splits into its parts", () => {
    const task = branchTaskText("Compare.", "en", true);

    expect(INDEXED_SOURCE_READING_INSTRUCTION).toContain(
      "search the pages with search_index and read around a passage with read_index_chunk",
    );
    expect(splitBranchTask(task, task).map((part) => [part.kind, part.text.trim()])).toContainEqual(
      ["source-reading", INDEXED_SOURCE_READING_INSTRUCTION],
    );
  });

  it("labels a read of a web fragment without its identifier", () => {
    expect(toolIntent("read_index_chunk", { args: { chunkId: `web:${"a".repeat(64)}#0` } })).toBe(
      toolIntent("read_index_chunk", { args: {} }),
    );
  });
});
