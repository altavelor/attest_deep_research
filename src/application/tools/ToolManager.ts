import {
  ChatToolCall,
  ChatToolDefinition,
  DIRECT_PAGE_READING,
  FIND_IN_PAGES_TOOL,
  INDEX_SEARCH_TOOL,
  INDEXED_PAGE_READING,
  PageReadingTools,
  PageToolScope,
  PageToolSet,
  READ_INDEX_SECTION_TOOL,
  Tool,
  ToolDispatchContext,
  ToolExecution,
  ToolPermissions,
  UnavailableToolReason,
  WEB_SEARCH_TOOL,
  WEB_FETCH_URL_TOOL,
  WEB_LOAD_TOOL,
  describeUnavailableTool,
  executeTool,
  toolFailure,
} from "@core/agent";

export class ToolManager {
  private readonly handlers = new Map<string, Tool<unknown, unknown>>();
  private readonly permissions?: ToolPermissions;

  constructor(tools: Tool<unknown, unknown>[] = [], permissions?: ToolPermissions) {
    this.permissions = permissions;
    for (const tool of tools) {
      this.register(tool);
    }
  }

  register(tool: Tool<unknown, unknown>): void {
    const name = tool.definition.function.name;
    if (this.handlers.has(name)) {
      throw new Error(`Duplicate tool: ${name}.`);
    }
    this.handlers.set(name, tool);
  }

  /** True only when the tool is registered *and* permitted for this run. */
  has(name: string): boolean {
    const handler = this.handlers.get(name);
    return handler !== undefined && this.permits(handler);
  }

  /** Tells what a permitted tool covers besides stored web pages, if it reads them at all. */
  pageScope(name: string): PageToolScope | undefined {
    return this.has(name) ? this.handlers.get(name)?.pageScope : undefined;
  }

  /** Names the tools this run searches and reads stored web pages with. */
  pageReading(): PageReadingTools {
    return this.pageScope(INDEX_SEARCH_TOOL) ? INDEXED_PAGE_READING : DIRECT_PAGE_READING;
  }

  /** Names the page tool set of a run that searches stored web pages with the index tools. */
  pageToolSet(): PageToolSet | undefined {
    if (!this.pageScope(INDEX_SEARCH_TOOL)) return undefined;
    return this.pageScope(READ_INDEX_SECTION_TOOL) ? "full" : "basic";
  }

  /** Names what the stored pages hold when the run can read stored pages from MCP but cannot open web URLs: results of MCP servers. */
  pageContent(): "mcp" | undefined {
    const readsPages =
      this.pageScope(INDEX_SEARCH_TOOL) !== undefined || this.has(FIND_IN_PAGES_TOOL);
    const readsWeb =
      this.has(WEB_SEARCH_TOOL) || this.has(WEB_FETCH_URL_TOOL) || this.has(WEB_LOAD_TOOL);
    return readsPages && !readsWeb ? "mcp" : undefined;
  }

  /** Permitted tool definitions, optionally narrowed to an allow-list of names. */
  definitions(allow?: readonly string[]): ChatToolDefinition[] {
    return Array.from(this.handlers.values())
      .filter((handler) => this.permits(handler))
      .filter((handler) => allow === undefined || allow.includes(handler.definition.function.name))
      .map((handler) => handler.definition);
  }

  async execute(
    call: ChatToolCall,
    context: ToolDispatchContext = {},
  ): Promise<ToolExecution<unknown>> {
    const handler = this.handlers.get(call.name);
    if (!handler) return this.unavailable(call.name, "not-offered");
    if (!this.permits(handler)) return this.unavailable(call.name, "not-permitted");
    return executeTool(handler, call, context);
  }

  private unavailable(name: string, reason: UnavailableToolReason): ToolExecution<never> {
    const available = this.definitions().map((definition) => definition.function.name);
    const description = describeUnavailableTool(name, { reason, available });
    return toolFailure(description.code, description.modelMessage, false, {
      userMessageKey: description.userMessageKey,
      params: description.params,
    });
  }

  private permits(tool: Tool<unknown, unknown>): boolean {
    if (this.permissions === undefined || tool.requires === undefined) {
      return true;
    }
    return tool.requires(this.permissions);
  }
}
