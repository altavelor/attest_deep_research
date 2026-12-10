import { isMcpOmittedCallsEntry, type McpDiagnostics } from "@core/mcp";
import { card, dataTable, sub } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { el, ReportNode } from "../tree";

/** Draws the MCP servers and calls of a turn as tables, or null for a turn without MCP servers or calls. */
export function mcpNode(mcp: McpDiagnostics | null): ReportNode | null {
  if (!mcp) return null;
  const servers = Array.isArray(mcp.servers) ? mcp.servers : [];
  const calls = Array.isArray(mcp.calls) ? mcp.calls : [];
  if (servers.length === 0 && calls.length === 0) return null;
  const serverTable = dataTable(
    [
      "Server",
      "Transport",
      "Endpoint",
      "Enabled",
      "Offered",
      "Approval",
      "Protocol",
      "Checked",
      "Last error",
    ],
    servers.map((server) => [
      server.name,
      server.transport,
      server.endpoint,
      server.enabledInChat ? "yes" : "no",
      server.offeredTools,
      server.toolApproval,
      server.protocolVersion ?? "—",
      server.catalogCheckedAt ?? "—",
      server.lastErrorCode ?? "—",
    ]),
  );
  const recorded = calls.filter((call) => !isMcpOmittedCallsEntry(call));
  const unrecorded = calls.filter(isMcpOmittedCallsEntry);
  const children: ReportNode[] = [sub("Servers"), serverTable];
  if (mcp.omittedTools > 0) {
    children.push(
      el("p", undefined, `${mcp.omittedTools} tool(s) over the limit were not offered`),
    );
  }
  if (calls.length > 0) children.push(sub("Calls"));
  if (recorded.length > 0) {
    children.push(
      dataTable(
        ["Server", "Item", "Kind", "ms", "Outcome", "Approval"],
        recorded.map((call) => [
          call.server,
          call.item,
          call.itemKind,
          call.durationMs,
          call.ok ? "ok" : (call.errorCode ?? "failed"),
          call.approval,
        ]),
      ),
    );
  }
  for (const entry of unrecorded) {
    children.push(el("p", undefined, `${entry.item} call(s) not recorded`));
  }
  return card("MCP", children, { id: SECTION_IDS.mcp });
}
