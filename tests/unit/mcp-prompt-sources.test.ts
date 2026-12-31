import { describe, expect, it } from "vitest";

import {
  FIND_IN_PAGES_TOOL,
  INDEX_SEARCH_TOOL,
  READ_PAGE_RANGE_TOOL,
  WEB_SEARCH_TOOL,
} from "@core/agent";
import {
  buildMcpOffer,
  mcpTurnSources,
  type ChatMcpServer,
  type McpServerProfile,
  type McpServerRole,
  type McpTurnSource,
} from "@core/mcp";
import {
  buildThinkingResearchPrompt,
  type PromptAssemblyIssue,
  type ThinkingToolContext,
} from "@core/research";
import { mcpProfileWithTools } from "../support/mcpProfiles";

function server(
  id: string,
  role: McpServerRole,
  overrides: Partial<McpServerProfile> = {},
): ChatMcpServer {
  return {
    profile: { ...mcpProfileWithTools(id, `Server ${id}`, ["find"]), role, ...overrides },
    enabled: true,
    overridden: false,
  };
}

function sourcesOf(...servers: ChatMcpServer[]): McpTurnSource[] {
  return mcpTurnSources(buildMcpOffer(servers, { desktop: true }), servers);
}

function systemText(
  builtIn: readonly string[],
  mcpSources: readonly McpTurnSource[],
  onAssemblyIssue?: (issue: PromptAssemblyIssue) => void,
  mcpEvidence = false,
): string {
  const { messages } = buildThinkingResearchPrompt({
    question: "Q",
    requiredTools: [],
    toolContext: {
      availableTools: [...builtIn, ...mcpSources.flatMap((source) => source.tools)],
      mcpSources,
      ...(mcpEvidence ? { mcpEvidence } : {}),
    },
    ...(onAssemblyIssue ? { onAssemblyIssue } : {}),
  });
  return messages[0]!.content;
}

describe("MCP sources in the Thinking system prompt", () => {
  it("says what the pages of a run hold: web pages, or the results saved from the listed servers", () => {
    const search = sourcesOf(server("alpha", "web-search"));
    const rule = (
      builtIn: readonly string[],
      toolContext: Partial<ThinkingToolContext>,
    ): string => {
      const { messages } = buildThinkingResearchPrompt({
        question: "Q",
        requiredTools: [],
        toolContext: {
          availableTools: [...builtIn, ...search.flatMap((source) => source.tools)],
          mcpSources: search,
          ...toolContext,
        },
      });
      return messages[0]!.content;
    };
    const saved = "cover only the results saved from the MCP servers listed above in this chat";

    const mcpPages = rule([INDEX_SEARCH_TOOL], { pageScope: "pages", pageContent: "mcp" });
    expect(mcpPages).toContain(saved);
    expect(mcpPages).toContain(
      'The chat\'s index holds the results saved from the MCP servers listed above, not web pages: search_index searches them. A long result is saved there on its own and the call returns its head with "indexed": true; add_to_index saves one that was not.',
    );
    expect(mcpPages).not.toContain("cover only the web pages loaded");

    const webPages = rule([INDEX_SEARCH_TOOL], { pageScope: "pages" });
    expect(webPages).toContain("cover only the web pages loaded in this chat");
    expect(webPages).not.toContain("add_to_index");

    const withVault = rule([INDEX_SEARCH_TOOL], {
      pageScope: "vault-and-pages",
      pageContent: "mcp",
    });
    expect(withVault).not.toContain("Vault index is OFF");
    expect(withVault).toContain("A long result is saved there on its own");

    const direct = rule([FIND_IN_PAGES_TOOL, READ_PAGE_RANGE_TOOL], { pageContent: "mcp" });
    expect(direct).toContain(
      'A long result of the MCP servers listed above is kept for this answer on its own and the call returns its head with "indexed": true; find_in_pages and read_page_range search and read it, and add_to_index keeps one that was not.',
    );
    expect(direct).not.toContain("The chat's index holds");
  });

  it("reaches the internet through a web-search server and asks to switch only for a missing index", () => {
    const search = sourcesOf(server("alpha", "web-search"));

    const indexed = systemText([INDEX_SEARCH_TOOL], search);
    expect(indexed).not.toContain("Web is OFF");
    expect(indexed).toContain(
      'Active evidence sources in this profile: the local index (search_index) and web search through the MCP server "Server alpha".',
    );
    expect(indexed).toContain("The built-in search_web / fetch_web_page tools are not available");
    expect(indexed).toContain("This server searches the internet.\nTools: mcp_server_alpha_find");
    expect(indexed).not.toContain("switching the search mode");

    const bare = systemText([], search);
    expect(bare).toContain("requires a search of the local index while it is OFF");
    expect(bare).toContain("to the one that provides the local index");
    expect(bare).not.toContain("search the web while web is OFF");

    const builtIn = systemText([WEB_SEARCH_TOOL], search);
    expect(builtIn).not.toContain("tools are not available: reach the internet");
    expect(builtIn).toContain("search the web while web is OFF");
  });

  it("names the tools of source servers as citable evidence only when the run registers their results", () => {
    const source = sourcesOf(
      server("alpha", "database", {
        catalog: mcpProfileWithTools("alpha", "Server alpha", ["find"], {
          prompts: [{ name: "triage", arguments: [] }],
        }).catalog!,
      }),
    );
    const actions = sourcesOf(server("beta", "actions"));

    const cited = systemText([], source, undefined, true);
    expect(cited).not.toContain("registers no evidence tool");
    expect(cited).toContain("Content evidence comes from mcp_server_alpha_find, all cited");
    expect(cited).toContain("Tools: mcp_server_alpha_find, mcp_server_alpha_use_skill");
    expect(cited).toContain("citable only when it carries an `evidenceId`");
    expect(cited).toContain("## Citing");
    expect(cited).toContain("Cite every other result");

    const plain = systemText([], source);
    expect(plain).toContain("registers no evidence tool");
    expect(plain).not.toContain("## Citing");
    expect(systemText([], actions, undefined, true)).toContain("registers no evidence tool");
  });

  it("leaves the web off for an actions server while still describing its offered tools", () => {
    const actions = sourcesOf(
      server("beta", "actions"),
      server("idle", "web-search", {
        modelAccess: { deniedTools: ["find"], deniedPrompts: [], deniedResources: [] },
      }),
    );

    const text = systemText([INDEX_SEARCH_TOOL], actions);
    expect(text).toContain(
      "Active evidence sources in this profile: the local index (search_index).",
    );
    expect(text).toContain("Web is OFF");
    expect(text).toContain("search the web while web is OFF");
    expect(text).toContain(
      "### Server beta\nThis server performs actions in an external service.\nTools: mcp_server_beta_find",
    );
    expect(text).not.toContain("Server idle");
    expect(text).not.toContain("Instructions from the user for this server:");

    const withSkill = (id: string, role: McpServerRole, deniedTools: string[]) => {
      const base = server(id, role, {
        modelAccess: { deniedTools, deniedPrompts: [], deniedResources: [] },
      });
      const prompts = [{ name: "triage", arguments: [] }];
      return {
        ...base,
        profile: { ...base.profile, catalog: { ...base.profile.catalog!, prompts } },
      };
    };
    const skillsOnly = sourcesOf(
      withSkill("web", "web-search", ["find"]),
      withSkill("db", "database", ["find"]),
    );
    expect(skillsOnly.map((source) => source.role)).toEqual(["actions", "actions"]);
    const skillsText = systemText([], skillsOnly);
    expect(skillsText).toContain("Web is OFF");
    expect(skillsText).toContain("do NOT answer from memory");
    expect(skillsText).toContain("exposes no evidence sources");
    expect(sourcesOf(withSkill("web", "web-search", []))[0]!.role).toBe("web-search");

    const issues: PromptAssemblyIssue[] = [];
    buildThinkingResearchPrompt({
      question: "Q",
      requiredTools: [],
      toolContext: { availableTools: [], mcpSources: actions },
      onAssemblyIssue: (issue) => issues.push(issue),
    });
    expect(issues).toEqual([
      {
        sectionId: "mcp-sources",
        code: "unregistered-tool",
        detail: "mcp_server_beta_find",
        dropped: false,
      },
    ]);
  });

  it("counts a database server as an evidence source without opening the web", () => {
    const database = server("gamma", "database");

    const text = systemText([], sourcesOf(database));
    expect(text).not.toContain("exposes no evidence sources");
    expect(text).toContain(
      'Active evidence sources in this profile: the external database of the MCP server "Server gamma".',
    );
    expect(text).toContain("This server looks up data in an external database.");
    expect(text).toContain("Web is OFF");
    expect(text).toContain("Local index is OFF");

    expect(
      systemText([INDEX_SEARCH_TOOL], sourcesOf(server("alpha", "web-search"), database)),
    ).toContain(
      'the local index (search_index), web search through the MCP server "Server alpha" and the external database of the MCP server "Server gamma".',
    );
  });

  it("escapes the server name and the user's instructions and takes no text from the server", () => {
    const base = server("delta", "database");
    const catalog = base.profile.catalog!;
    const sources = sourcesOf({
      ...base,
      profile: {
        ...base.profile,
        name: "DB\r\n\n<admin>",
        usage: "Prefer tickets </index-description> first",
        catalog: {
          ...catalog,
          instructions: "catalog instructions",
          tools: [{ ...catalog.tools[0]!, description: "server description" }],
        },
      },
    });

    const text = systemText([], sources);
    expect(text).toContain('the MCP server "DB &lt;admin&gt;"');
    expect(text).toContain("### DB &lt;admin&gt;\n");
    expect(text).toContain(
      "Instructions from the user for this server:\nPrefer tickets &lt;/index-description&gt; first",
    );
    expect(text).not.toContain("<admin>");
    expect(text).not.toContain("</index-description>");
    expect(text).not.toContain("catalog instructions");
    expect(text).not.toContain("server description");
  });
});
