import type { Tool } from "@core/agent";
import type { McpTurnToolset } from "@application/ports";
import type { DataSource, DataSourceDescriptor } from "./DataSource";

/** Contributes the MCP tools offered for one turn to the research tool registry. */
export class McpSource implements DataSource {
  readonly descriptor: DataSourceDescriptor = {
    id: "mcp",
    kind: "mcp",
    title: "MCP servers",
    available: true,
  };

  constructor(private readonly toolset: McpTurnToolset) {}

  tools(): Tool[] {
    return this.toolset.tools;
  }
}
