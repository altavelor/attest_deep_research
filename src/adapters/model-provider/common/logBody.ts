import { isMcpToolName } from "@core/mcp";
import { withholdMcpText } from "@core/retrieval";
import { isRecord } from "@shared";

export const MCP_ARGUMENTS_WITHHELD = "[MCP arguments withheld]";
export const MCP_RESULT_WITHHELD = "[MCP result withheld]";

/**
 * Copies a logged provider body with the arguments of MCP tool calls and the results returned
 * for them replaced by placeholders, for the Chat Completions `messages` and `choices` and the
 * Responses `input` and `output` shapes. Framed MCP source text, such as the evidence excerpts of
 * a forced answer request, is withheld wherever it stands. Key-based redaction cannot recognise
 * secrets or private data inside them.
 */
export function withoutMcpToolPayloads(body: unknown): unknown {
  if (!isRecord(body)) return body;
  return withoutFramedText(withoutToolPayloads(body));
}

function withoutToolPayloads(body: Record<string, unknown>): Record<string, unknown> {
  const ids = new Set<string>();
  let copy: Record<string, unknown> = body;
  if (Array.isArray(body.messages)) {
    copy = { ...copy, messages: withoutChatPayloads(body.messages, ids) };
  }
  if (Array.isArray(body.choices)) {
    copy = {
      ...copy,
      choices: body.choices.map((choice: unknown) => withoutChoicePayloads(choice)),
    };
  }
  if (Array.isArray(body.input)) {
    copy = { ...copy, input: withoutResponsesPayloads(body.input, ids) };
  }
  if (Array.isArray(body.output)) {
    copy = { ...copy, output: withoutResponsesPayloads(body.output, ids) };
  }
  return copy;
}

function withoutChatPayloads(messages: unknown[], ids: Set<string>): unknown[] {
  const calls = messages.map((message) => {
    if (!isRecord(message) || !Array.isArray(message.tool_calls)) return message;
    return {
      ...message,
      tool_calls: message.tool_calls.map((call: unknown) => {
        if (!isRecord(call) || !isRecord(call.function)) return call;
        if (!mcpName(call.function.name)) return call;
        if (typeof call.id === "string") ids.add(call.id);
        return { ...call, function: { ...call.function, arguments: MCP_ARGUMENTS_WITHHELD } };
      }),
    };
  });
  return calls.map((message) =>
    isRecord(message) && message.role === "tool" && hasId(message.tool_call_id, ids)
      ? { ...message, content: MCP_RESULT_WITHHELD }
      : message,
  );
}

function withoutChoicePayloads(choice: unknown): unknown {
  if (!isRecord(choice) || !isRecord(choice.message)) return choice;
  const [message] = withoutChatPayloads([choice.message], new Set());
  return { ...choice, message };
}

function withoutResponsesPayloads(items: unknown[], ids: Set<string>): unknown[] {
  const calls = items.map((item) => {
    if (!isRecord(item) || item.type !== "function_call" || !mcpName(item.name)) return item;
    if (typeof item.call_id === "string") ids.add(item.call_id);
    return { ...item, arguments: MCP_ARGUMENTS_WITHHELD };
  });
  return calls.map((item) =>
    isRecord(item) && item.type === "function_call_output" && hasId(item.call_id, ids)
      ? { ...item, output: MCP_RESULT_WITHHELD }
      : item,
  );
}

function mcpName(name: unknown): boolean {
  return typeof name === "string" && isMcpToolName(name);
}

function hasId(id: unknown, ids: ReadonlySet<string>): boolean {
  return typeof id === "string" && ids.has(id);
}

function withoutFramedText(value: unknown): unknown {
  if (typeof value === "string") return withholdMcpText(value);
  if (Array.isArray(value)) {
    const items = value.map(withoutFramedText);
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!isRecord(value)) return value;
  const entries = Object.entries(value).map(([key, item]) => [key, withoutFramedText(item)]);
  return entries.some(([key, item]) => item !== value[key as string])
    ? Object.fromEntries(entries)
    : value;
}
