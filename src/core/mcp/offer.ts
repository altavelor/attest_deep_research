import type { ChatToolDefinition } from "@core/agent";
import { isMcpItemAllowed, type McpItemKind } from "./access";
import { revealMcpHiddenChars } from "./display";
import { boundMcpSchema, type McpToolSummary } from "./catalog";
import type { ChatMcpServer } from "./chatServers";
import type { McpLaunchCheck } from "./launch";
import { MCP_MAX_OFFERED_TOOLS, MCP_TOOL_DESCRIPTION_CHARS } from "./limits";
import { mcpTransportAvailable, type McpServerProfile } from "./profile";
import {
  MCP_READ_RESOURCE_TOOL,
  MCP_SERVICE_KEY_CHARS,
  MCP_USE_SKILL_TOOL,
  readResourceDefinition,
  useSkillDefinition,
} from "./serviceTools";
import { clip } from "./values";

export const MCP_TOOL_PREFIX = "mcp_";

export interface McpOfferedTool {
  name: string;
  serverId: string;
  serverName: string;
  itemKind: McpItemKind;
  itemName: string;
  itemTitle?: string;
  definition: ChatToolDefinition;
  readOnly: boolean;
  destructive: boolean;
  allowedKeys?: readonly string[];
}

export interface McpOffer {
  tools: McpOfferedTool[];
  omitted: number;
}

const MAX_TOOL_NAME = 64;
const MAX_SLUG = 16;

/** Tells whether a model-facing tool name belongs to an MCP server. */
export function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX);
}

/** Tells whether a chat server takes part in a turn: enabled, checked, fresh, reachable here and, for a local command, confirmed on this device. */
export function mcpServerOffered(
  server: ChatMcpServer,
  desktop: boolean,
  launchAllowed?: McpLaunchCheck,
): boolean {
  const { profile } = server;
  return (
    server.enabled &&
    profile.catalog !== undefined &&
    profile.lastCheckError === undefined &&
    profile.catalogStale !== true &&
    mcpTransportAvailable(profile.transport.kind, desktop) &&
    (profile.transport.kind !== "stdio" || launchAllowed === undefined || launchAllowed(profile))
  );
}

/**
 * Builds the tools a turn offers the model from the stored catalogs of the
 * chat's servers, in settings and catalog order; a server's `use_skill` and
 * `read_resource` tools follow its own tools when it has allowed skills or resources.
 * Every model-facing name is unique and at most 64 characters; tools past the limit are only counted.
 */
export function buildMcpOffer(
  servers: readonly ChatMcpServer[],
  options: { desktop: boolean; launchAllowed?: McpLaunchCheck },
): McpOffer {
  const tools: McpOfferedTool[] = [];
  const names = new Set<string>();
  const slugs = new Set<string>();
  let omitted = 0;
  for (const server of servers) {
    if (!mcpServerOffered(server, options.desktop, options.launchAllowed)) continue;
    const { profile } = server;
    const catalog = profile.catalog;
    const access = profile.modelAccess;
    const allowed = (catalog?.tools ?? []).filter((tool) =>
      isMcpItemAllowed(access, "tool", tool.name),
    );
    const prompts = (catalog?.prompts ?? []).filter(
      (prompt) =>
        prompt.name.length <= MCP_SERVICE_KEY_CHARS &&
        isMcpItemAllowed(access, "prompt", prompt.name),
    );
    const resources = (catalog?.resources ?? []).filter(
      (resource) =>
        resource.uri.length <= MCP_SERVICE_KEY_CHARS &&
        isMcpItemAllowed(access, "resource", resource.uri),
    );
    if (allowed.length + prompts.length + resources.length === 0) continue;
    const slug = uniqueName(serverSlug(profile.name), slugs, Number.POSITIVE_INFINITY);
    slugs.add(slug);
    const entries: { suffix: string; build: (name: string) => McpOfferedTool }[] = [
      ...allowed.map((tool) => ({
        suffix: tool.name.replace(/[^a-zA-Z0-9_-]/g, "_"),
        build: (name: string) => offeredTool(name, profile, tool),
      })),
      ...(prompts.length === 0
        ? []
        : [
            {
              suffix: MCP_USE_SKILL_TOOL,
              build: (name: string) =>
                serviceTool(
                  name,
                  profile,
                  "prompt",
                  MCP_USE_SKILL_TOOL,
                  useSkillDefinition(name, profile.name, prompts),
                ),
            },
          ]),
      ...(resources.length === 0
        ? []
        : [
            {
              suffix: MCP_READ_RESOURCE_TOOL,
              build: (name: string) =>
                serviceTool(
                  name,
                  profile,
                  "resource",
                  MCP_READ_RESOURCE_TOOL,
                  readResourceDefinition(name, profile.name, resources),
                ),
            },
          ]),
    ];
    for (const entry of entries) {
      if (tools.length >= MCP_MAX_OFFERED_TOOLS) {
        omitted += 1;
        continue;
      }
      const name = uniqueName(
        clip(`${MCP_TOOL_PREFIX}${slug}_${entry.suffix}`, MAX_TOOL_NAME),
        names,
        MAX_TOOL_NAME,
      );
      names.add(name);
      tools.push(entry.build(name));
    }
  }
  return { tools, omitted };
}

/** Tells whether the chat's servers give a turn at least one tool to offer the model. */
export function chatOffersMcpTools(
  servers: readonly ChatMcpServer[],
  options: { desktop: boolean; launchAllowed?: McpLaunchCheck },
): boolean {
  return buildMcpOffer(servers, options).tools.length > 0;
}

function offeredTool(
  name: string,
  profile: McpServerProfile,
  tool: McpToolSummary,
): McpOfferedTool {
  const schema = boundMcpSchema(tool.inputSchema);
  const summary = tool.description ?? tool.title ?? "";
  return {
    name,
    serverId: profile.id,
    serverName: profile.name,
    itemKind: "tool",
    itemName: tool.name,
    ...(tool.title === undefined ? {} : { itemTitle: tool.title }),
    definition: {
      type: "function",
      function: {
        name,
        description: clip(
          `[${profile.name}] ${revealMcpHiddenChars(summary, true)}`,
          MCP_TOOL_DESCRIPTION_CHARS,
        ),
        parameters: schema.type === "object" ? schema : { type: "object", properties: {} },
      },
    },
    readOnly: tool.readOnlyHint,
    destructive: tool.destructiveHint,
  };
}

function serviceTool(
  name: string,
  profile: McpServerProfile,
  itemKind: McpItemKind,
  itemName: string,
  service: { definition: ChatToolDefinition; keys: readonly string[] },
): McpOfferedTool {
  return {
    name,
    serverId: profile.id,
    serverName: profile.name,
    itemKind,
    itemName,
    definition: service.definition,
    readOnly: true,
    destructive: false,
    allowedKeys: service.keys,
  };
}

/**
 * Names the service tool a profile's skills or resources would be offered through
 * when every listed profile is enabled, including any suffix that resolves a clash.
 * Falls back to the unsuffixed name when the profile would offer no such tool.
 */
export function mcpServiceToolName(
  profiles: readonly McpServerProfile[],
  profile: McpServerProfile,
  kind: "prompt" | "resource",
): string {
  const listed = profiles.some((candidate) => candidate.id === profile.id)
    ? profiles.map((candidate) => (candidate.id === profile.id ? profile : candidate))
    : [...profiles, profile];
  const servers = listed.map((candidate) => {
    const { lastCheckError: _error, ...rest } = candidate;
    return { profile: { ...rest, catalogStale: false }, enabled: true, overridden: false };
  });
  const offered = buildMcpOffer(servers, { desktop: true }).tools.find(
    (tool) => tool.serverId === profile.id && tool.itemKind === kind,
  );
  const suffix = kind === "prompt" ? MCP_USE_SKILL_TOOL : MCP_READ_RESOURCE_TOOL;
  return offered?.name ?? `${MCP_TOOL_PREFIX}${serverSlug(profile.name)}_${suffix}`;
}

function serverSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, MAX_SLUG)
    .replace(/^_+|_+$/g, "");
  return slug || "server";
}

function uniqueName(base: string, taken: ReadonlySet<string>, limit: number): string {
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = `_${index}`;
    const candidate = `${base.slice(0, limit - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}
