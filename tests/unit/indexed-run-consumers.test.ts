import { citationReviewMessage } from "@application/use-cases/research/sub-agent/citationReview";
import { INDEXED_PAGE_READING, toolIntent } from "@core/agent";
import {
  ageToolResults,
  buildThinkingPromptSections,
  buildThinkingResearchMessages,
} from "@core/research";
import {
  INDEXED_SOURCE_READING_INSTRUCTION,
  MCP_DIRECT_SOURCE_READING_INSTRUCTION,
  MCP_INDEXED_SOURCE_READING_INSTRUCTION,
  SOURCE_READING_INSTRUCTION,
  branchTaskText,
  splitBranchTask,
} from "@core/research/deepResearch";

const WEB = ["search_web", "load_web_pages"];
const PAGES = ["search_index", "read_index_chunk"];

function systemText(
  availableTools: string[],
  pageScope: "pages" | "vault-and-pages",
  pageToolSet: "basic" | "full" = "basic",
) {
  return String(
    buildThinkingResearchMessages({
      question: "Question",
      requiredTools: [],
      toolContext: { availableTools, pageScope, pageToolSet },
    })[0]!.content,
  );
}

describe("consumers of an indexed run's page tools", () => {
  it("says the vault is off without denying search_index in a web-only run", () => {
    const system = systemText([...WEB, ...PAGES], "pages");

    expect(system).toContain("web search (search_web, load_web_pages)");
    expect(system).toContain("## Using web search (search_web, load_web_pages)");
    expect(system).toContain(
      "Load the pages you mean to read: call load_web_pages with the `resultId` handles",
    );
    expect(system).toContain("an address the user gave goes in `urls`.");
    expect(system).toContain(
      "A load returns quotes picked for the question; search what they leave open with search_index. " +
        "Load a held page again for a new question.",
    );
    expect(system).toContain("When a quote or passage does not show whose claim it is");
    expect(system).not.toContain("fetch_web_page");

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

  it("asks only a run with the full page tool set to walk the sections of a page", () => {
    const tools = [...WEB, ...PAGES, "list_index_chunks", "read_index_section"];
    const walk =
      "Walk the sections of a page that bears on a point: get_index_source_outline, then " +
      "list_index_chunks (`headingPath`) and read_index_section, following `cursor`.";

    expect(systemText(tools, "pages", "full")).toContain(walk);
    const basic = systemText(tools, "vault-and-pages", "basic");
    expect(basic).not.toContain("Walk the sections");
    expect(basic).toContain("If a top vault result looks like a heading");
    expect(systemText(tools, "vault-and-pages", "full")).toContain("If a top result looks");
  });

  it("names the load tool wherever a section lists the tool that opens pages", () => {
    const sections = buildThinkingPromptSections({
      question: "Download the pdf",
      requiredTools: [],
      toolContext: {
        availableTools: [...WEB, ...PAGES, "run_subagent", "download_document"],
        pageScope: "pages",
      },
    });
    const section = (id: string) => sections.find((entry) => entry.id === id)!;

    expect(section("sub-agent").content).toContain("load_web_pages");
    expect(section("download").content).toContain("search_web / load_web_pages");
    expect(section("web-usage").referencedTools).toContain("load_web_pages");
  });

  it("keeps the vault rules and adds the page rules when both are searched", () => {
    const system = systemText([...WEB, ...PAGES], "vault-and-pages");

    expect(system).toContain("the local index (search_index)");
    expect(system).toContain("## Using the local index");
    expect(system).toContain("a page address in `sourcePath` only raises chosen ones");
  });

  it("points aged search and load results at what each index tool takes", () => {
    const search = JSON.stringify({
      ok: true,
      results: [{ resultId: "r", url: "https://example.com", snippet: "s".repeat(2_000) }],
    });
    const loaded = JSON.stringify({
      ok: true,
      pages: [
        {
          ok: true,
          resultId: "r",
          url: "https://example.com",
          status: "processing",
          totalChars: 90,
          outline: [{ offset: 0, title: "t".repeat(2_000) }],
        },
        { ok: false, url: "http://127.0.0.1/", error: { code: "unsafe-web-url" } },
      ],
    });

    const outcome = ageToolResults(
      [
        { role: "tool", content: search, toolCallId: "s" },
        { role: "tool", content: loaded, toolCallId: "f" },
      ],
      new Map([
        ["s", { tool: "search_web", round: 1 }],
        ["f", { tool: "load_web_pages", round: 1 }],
      ]),
      {
        currentRound: 9,
        triggerChars: 1,
        reading: INDEXED_PAGE_READING,
      },
    );

    const [aged, agedLoad] = outcome.replacements.map(({ message }) => JSON.parse(message.content));
    expect(aged.hint).toBe(
      "Older search result: snippets were dropped. Load a page with load_web_pages by resultId; " +
        "pages already loaded stay readable with search_index / read_index_chunk.",
    );
    expect(agedLoad).toEqual({
      aged: true,
      pages: [
        { resultId: "r", url: "https://example.com", chars: 90, status: "processing" },
        { url: "http://127.0.0.1/", failed: true, code: "unsafe-web-url" },
      ],
      hint:
        "Older page load: pages not marked failed stay readable with search_index, or with " +
        "read_index_chunk and a resultId as chunkId; pages marked failed were not loaded.",
    });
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
      INDEXED_PAGE_READING,
    );

    expect(message).toContain(
      "were never read. Load each with load_web_pages, its address in `urls` or its resultId in " +
        "`resultIds`, then read it with search_index or read_index_chunk. Then correct",
    );
  });

  it("composes an indexed branch task that still splits into its parts", () => {
    const task = branchTaskText("Compare.", "en", "indexed");

    expect(INDEXED_SOURCE_READING_INSTRUCTION).toContain(
      "Load every web page you cite with load_web_pages",
    );
    expect(INDEXED_SOURCE_READING_INSTRUCTION).toContain(
      "A load returns quotes picked for the question: search the pages with search_index and read around a passage with read_index_chunk",
    );
    expect(splitBranchTask(task, task).map((part) => [part.kind, part.text.trim()])).toContainEqual(
      ["source-reading", INDEXED_SOURCE_READING_INSTRUCTION],
    );
  });

  it.each([
    ["mcp-indexed", MCP_INDEXED_SOURCE_READING_INSTRUCTION, ["search_index", "read_index_chunk"]],
    ["mcp-direct", MCP_DIRECT_SOURCE_READING_INSTRUCTION, ["find_in_pages", "read_page_range"]],
  ] as const)(
    "composes a %s branch task that names only tools the branch has and still splits",
    (reading, instruction, tools) => {
      const task = branchTaskText("Compare.", "en", reading);

      expect(instruction).toContain("add_to_index");
      for (const tool of tools) expect(instruction).toContain(tool);
      expect(instruction).not.toMatch(/fetch_web_page|load_web_pages|web page/u);
      expect(instruction.length).toBeLessThanOrEqual(SOURCE_READING_INSTRUCTION.length);
      expect(
        splitBranchTask(task, task).map((part) => [part.kind, part.text.trim()]),
      ).toContainEqual(["source-reading", instruction]);
    },
  );

  it("labels a read of a web fragment without its identifier", () => {
    expect(toolIntent("read_index_chunk", { args: { chunkId: `web:${"a".repeat(64)}#0` } })).toBe(
      toolIntent("read_index_chunk", { args: {} }),
    );
  });
});
