import type { NoteToolService } from "@application/research/toolPorts";
import type { ChatWebPages, McpTurnToolset, WebPageReader } from "@application/ports";
import type { ResearchStreamEvent } from "@application/contracts/research";
import { ResearchService } from "@application/use-cases/research";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { runToolLoop } from "@adapters/research-tools";
import { RUN_JS_TOOL, type ModelRoundRequest, type ModelRoundResult } from "@core/agent";
import { collectAsync } from "./async";
import { fixedNow } from "./factories";
import { FINAL, type ScriptedRounds } from "./mcpThinkingHarness";
import {
  FakeChatModel,
  FakeRetriever,
  FakeSearchProvider,
  scriptedModelRounds,
} from "./researchFakes";

export const NOTE_TOOL = "read_note";

/** Returns a model round that calls the script tool the chat offers besides the MCP tools. */
export function scriptRound(id: string): ModelRoundResult {
  return {
    items: [
      { type: "toolCall", call: { id, name: RUN_JS_TOOL, arguments: { code: "1", inputs: {} } } },
    ],
    stopReason: "tool_calls",
  };
}

/** Builds note tools that offer one definition and record the calls they receive. */
export function fakeNoteTools(): NoteToolService & { executed: string[] } {
  const executed: string[] = [];
  return {
    executed,
    setCitationProvider: () => undefined,
    definitions: () => [
      {
        type: "function",
        function: { name: NOTE_TOOL, description: "Reads a note.", parameters: { type: "object" } },
      },
    ],
    mutationEnabled: () => false,
    execute: async (call) => {
      executed.push(call.name);
      return { ok: true, result: '{"ok":true}' };
    },
  };
}

/** Runs one turn of the real research service in the given mode with scripted model rounds, every built-in source present and the chat's MCP toolset given. */
export function runInstant(
  mcp: McpTurnToolset | undefined,
  rounds: ScriptedRounds,
  options: {
    mode?: "instant" | "thinking";
    toolsEnabled?: boolean;
    noteTools?: NoteToolService;
    signal?: AbortSignal;
    toolCalls?: boolean;
    webPages?: ChatWebPages;
    webPageReader?: WebPageReader;
  } = {},
) {
  const modelRound = scriptedModelRounds((request: ModelRoundRequest, index) =>
    typeof rounds === "function" ? rounds(request, index) : (rounds[index - 1] ?? FINAL),
  );
  const scriptRuns: string[] = [];
  const scriptRunner = {
    run: async (request: { code: string }) => {
      scriptRuns.push(request.code);
      return { ok: true as const, result: 1, logs: [] };
    },
  };
  const service = new ResearchService({
    toolsetFactory: (toolset) => createResearchToolRegistry(toolset, { scriptRunner }),
    runToolLoop,
    modelRound,
    modelRoundFactory: () => modelRound,
    retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
    ...(options.webPageReader
      ? { webPageReader: options.webPageReader }
      : { searchProvider: new FakeSearchProvider() }),
    chatModel: new FakeChatModel([{ content: "", isComplete: true }]),
    chatModelName: "m",
    toolsEnabled: options.toolsEnabled ?? true,
    ...(options.noteTools ? { noteTools: options.noteTools } : {}),
    ...(options.webPages ? { webPages: options.webPages } : {}),
    toolCapabilities: {
      calls: options.toolCalls ?? true,
      choiceRequired: true,
      choiceSpecific: true,
      parallelCalls: true,
    },
    now: fixedNow,
  });
  const events = collectAsync<ResearchStreamEvent>(
    service.answer({
      question: "File the PDF export bug",
      mode: options.mode ?? "instant",
      searchMode: "indexAndWeb",
      includeContextDiagnostics: true,
      ...(mcp ? { mcp } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    }),
  );
  const toolMessages = () =>
    modelRound.requests
      .flatMap((request) => request.messages)
      .filter((message) => message.role === "tool")
      .map((message) => String(message.content));
  return { modelRound, events, toolMessages, scriptRuns };
}
