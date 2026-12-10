import type { ChatToolDefinition } from "@core/agent";
import type { McpPromptSummary, McpResourceSummary } from "./catalog";
import { revealMcpHiddenChars } from "./display";
import { MCP_TOOL_DESCRIPTION_CHARS } from "./limits";
import { clip } from "./values";

export const MCP_USE_SKILL_TOOL = "use_skill";
export const MCP_READ_RESOURCE_TOOL = "read_resource";
export const MCP_SERVICE_KEY_CHARS = 1_000;

const LINE_CHARS = 200;
const MORE_LINE_ROOM = 40;

export interface McpServiceToolDefinition {
  definition: ChatToolDefinition;
  keys: string[];
}

/** Builds a server's `use_skill` tool; its `name` enum lists exactly the allowed skills that fit the description. */
export function useSkillDefinition(
  name: string,
  serverName: string,
  prompts: readonly McpPromptSummary[],
): McpServiceToolDefinition {
  const listed = listItems(
    `[${revealMcpHiddenChars(serverName)}] Get the instructions of a skill.`,
    prompts.map((prompt) => {
      const args = prompt.arguments
        .map((arg) => `${revealMcpHiddenChars(arg.name)}${arg.required ? "*" : ""}`)
        .join(", ");
      const summary = prompt.description ?? prompt.title;
      return {
        key: prompt.name,
        line: `${revealMcpHiddenChars(prompt.name)}${summary ? ` — ${revealMcpHiddenChars(summary)}` : ""}${args ? ` (arguments: ${args})` : ""}`,
      };
    }),
  );
  return {
    keys: listed.keys,
    definition: {
      type: "function",
      function: {
        name,
        description: listed.description,
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", enum: listed.keys },
            arguments: { type: "object", additionalProperties: { type: "string" } },
          },
          required: ["name"],
        },
      },
    },
  };
}

/** Builds a server's `read_resource` tool; its `uri` enum lists exactly the allowed resources that fit the description. */
export function readResourceDefinition(
  name: string,
  serverName: string,
  resources: readonly McpResourceSummary[],
): McpServiceToolDefinition {
  const listed = listItems(
    `[${revealMcpHiddenChars(serverName)}] Read a resource.`,
    resources.map((resource) => {
      const mime = resource.mimeType ? ` (${revealMcpHiddenChars(resource.mimeType)})` : "";
      return {
        key: resource.uri,
        line: `${revealMcpHiddenChars(resource.title ?? resource.name)} — ${revealMcpHiddenChars(resource.uri)}${mime}`,
      };
    }),
  );
  return {
    keys: listed.keys,
    definition: {
      type: "function",
      function: {
        name,
        description: listed.description,
        parameters: {
          type: "object",
          properties: { uri: { type: "string", enum: listed.keys } },
          required: ["uri"],
        },
      },
    },
  };
}

function listItems(
  header: string,
  items: readonly { key: string; line: string }[],
): { description: string; keys: string[] } {
  const budget = MCP_TOOL_DESCRIPTION_CHARS - MORE_LINE_ROOM;
  let description = clip(header, budget);
  const keys: string[] = [];
  for (const item of items) {
    if (item.key.length > MCP_SERVICE_KEY_CHARS) continue;
    const next = `${description}\n${clip(item.line, LINE_CHARS)}`;
    if (next.length > budget) break;
    description = next;
    keys.push(item.key);
  }
  const rest = items.length - keys.length;
  return {
    description: rest > 0 ? `${description}\n+${rest} more not offered` : description,
    keys,
  };
}
