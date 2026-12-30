import { describe, expect, it } from "vitest";

import type { ResearchStreamEvent } from "@application/contracts/research";
import type { McpTurnToolset } from "@application/ports";
import type { ModelRoundResult } from "@core/agent";
import { mcpEvidenceId } from "@application/sources";
import { MCP_INSTANT_MAX_ROUNDS } from "@core/mcp";
import { eventually, settle } from "../support/async";
import { fakeNoteTools, NOTE_TOOL, runInstant, scriptRound } from "../support/mcpInstantHarness";
import { callRound, FINAL, harness, TOOL } from "../support/mcpThinkingHarness";

function answerOf(events: ResearchStreamEvent[]) {
  const complete = events.find((event) => event.type === "complete");
  return complete?.type === "complete" ? complete.answer : undefined;
}

function offered(mcp: McpTurnToolset): string[] {
  return mcp.tools.map((tool) => tool.definition.function.name);
}

function noteCall(id: string): ModelRoundResult {
  return {
    items: [{ type: "toolCall", call: { id, name: NOTE_TOOL, arguments: {} } }],
    stopReason: "tool_calls",
  };
}

describe("MCP tools in an Instant turn", () => {
  it("S1 offers only the MCP tools, calls the server, labels the call and reports the server", async () => {
    const { mcp, calls } = harness({ usage: "Look here before answering about releases." });
    const noteTools = fakeNoteTools();
    const { modelRound, events } = runInstant(mcp, [callRound("c1")], { noteTools });
    const all = await events;
    const [first] = modelRound.requests;
    expect(first!.tools?.map((tool) => tool.function.name)).toEqual(offered(mcp));
    expect(first!.messages[0]!.content).toContain("## Connected MCP servers");
    expect(first!.messages[0]!.content).toContain("Look here before answering about releases.");
    expect(first!.messages[0]!.content).not.toContain("## Vault tools");
    expect(calls()[0]?.body?.params).toEqual({
      name: "search_issues",
      arguments: { query: "pdf" },
    });
    expect(noteTools.executed).toEqual([]);
    expect(all).toContainEqual(
      expect.objectContaining({
        type: "tool-call-start",
        label: "Трекер задач (tracker) › search_issues",
      }),
    );
    expect(answerOf(all)?.contextDiagnostics?.mcp?.calls).toEqual([
      expect.objectContaining({
        server: "Трекер задач (tracker)",
        item: "search_issues",
        ok: true,
      }),
    ]);
  });

  it("S2 does not call the server when the user declines in ask mode and still answers", async () => {
    const { mcp, calls, approvals } = harness({ approval: "ask" });
    const { events, toolMessages } = runInstant(mcp, [callRound("c1")]);
    await eventually(() => expect(approvals.pending("chat-1")).toHaveLength(1));
    approvals.resolve(approvals.pending("chat-1")[0]!.id, "decline");
    const all = await events;
    expect(calls()).toHaveLength(0);
    expect(toolMessages()[0]).toContain("mcp-call-declined");
    expect(answerOf(all)?.answer).toBe("Done.");
  });

  it("S3 asks once more with tool choice none after the rounds are spent, keeps the whole result budget and reports a missing answer", async () => {
    const { mcp, calls } = harness({
      script: {
        results: {
          "tools/call": () => ({ content: [{ type: "text", text: "x".repeat(19_000) }] }),
        },
      },
    });
    const rounds = Array.from({ length: MCP_INSTANT_MAX_ROUNDS }, (_, index) =>
      callRound(`c${index}`),
    );
    const last: ModelRoundResult = {
      items: [{ type: "text", text: "Final." }, ...callRound("late").items],
      stopReason: "tool_calls",
    };
    const { modelRound, events, toolMessages } = runInstant(mcp, [...rounds, last]);
    const all = await events;
    expect(modelRound.requests).toHaveLength(MCP_INSTANT_MAX_ROUNDS + 1);
    expect(modelRound.requests[MCP_INSTANT_MAX_ROUNDS - 1]!.tools).toHaveLength(
      offered(mcp).length,
    );
    const finalRequest = modelRound.requests[MCP_INSTANT_MAX_ROUNDS]!;
    expect(finalRequest.tools).toHaveLength(offered(mcp).length);
    expect(finalRequest.toolChoice).toEqual({ type: "none" });
    expect(modelRound.requests[0]!.toolChoice).toBeUndefined();
    expect(calls()).toHaveLength(MCP_INSTANT_MAX_ROUNDS);
    expect(toolMessages()[2]).not.toContain("tool-output-truncated");
    expect(answerOf(all)?.answer).toBe("Final.");

    const silent = runInstant(mcp, [...rounds, callRound("late")]);
    expect(answerOf(await silent.events)?.answer).toContain("did not write an answer");
  });

  it("S4 ends the turn as cancelled and drops the approval request when the user stops it while waiting", async () => {
    const { mcp, calls, approvals } = harness({ approval: "ask" });
    const controller = new AbortController();
    const { events } = runInstant(mcp, [callRound("c1")], { signal: controller.signal });
    await eventually(() => expect(approvals.pending("chat-1")).toHaveLength(1));
    controller.abort(new DOMException("Cancelled by user", "AbortError"));
    const all = await events.catch(() => []);
    await settle();
    expect(all.map((event) => event.type)).not.toContain("complete");
    expect(approvals.pending("chat-1")).toHaveLength(0);
    expect(calls()).toHaveLength(0);
  });

  it("S5 sends a plain request without tools when the model cannot call tools or the toolset is empty", async () => {
    const { mcp, calls } = harness();
    const toolless = runInstant(mcp, [], { toolsEnabled: false });
    await toolless.events;
    const empty = runInstant({ ...mcp, tools: [] }, []);
    await empty.events;
    expect(toolless.modelRound.requests).toHaveLength(1);
    expect(toolless.modelRound.requests[0]!.tools).toBeUndefined();
    expect(empty.modelRound.requests).toHaveLength(1);
    expect(empty.modelRound.requests[0]!.tools).toBeUndefined();
    expect(calls()).toHaveLength(0);
  });

  it("S6 refuses a tool the model names that the MCP toolset did not offer", async () => {
    const { mcp } = harness();
    const { events, toolMessages, scriptRuns } = runInstant(mcp, [scriptRound("s1")]);
    await events;
    expect(scriptRuns).toEqual([]);
    expect(toolMessages()[0]).toContain("tool-not-offered");
  });

  it("S7 gives a fallback after a failed Thinking attempt the note tools and the MCP tools together", async () => {
    const { mcp, calls } = harness();
    const noteTools = fakeNoteTools();
    const failed: ModelRoundResult = { items: [], stopReason: "error" };
    const both: ModelRoundResult = {
      items: [...noteCall("n1").items, ...callRound("c1").items],
      stopReason: "tool_calls",
    };
    const { modelRound, events } = runInstant(mcp, [failed, both, FINAL], {
      mode: "thinking",
      noteTools,
    });
    const all = await events;
    const fallbackRequest = modelRound.requests[1]!;
    expect(fallbackRequest.tools?.map((tool) => tool.function.name)).toEqual([
      NOTE_TOOL,
      ...offered(mcp),
    ]);
    expect(noteTools.executed).toEqual([NOTE_TOOL]);
    expect(calls()).toHaveLength(1);
    expect(all).toContainEqual(
      expect.objectContaining({ type: "tool-call-start", name: NOTE_TOOL, label: "Read note" }),
    );
  });

  it("fetches a URL from MCP in an Instant turn with Web enabled and no search engine", async () => {
    const url = "https://example.com/article";
    const content = "The article explains how to export the report.";
    const { mcp } = harness({ role: "web-search", toolText: url });
    const { events, modelRound, toolMessages } = runInstant(
      mcp,
      [
        callRound("search"),
        {
          items: [
            { type: "toolCall", call: { id: "read", name: "fetch_url", arguments: { url } } },
          ],
          stopReason: "tool_calls",
        },
      ],
      {
        webPageReader: {
          fetchPage: async () => ({
            ok: true,
            url,
            finalUrl: url,
            content,
            contentType: "text/html",
            bytes: content.length,
            redirects: [],
            truncated: false,
          }),
        },
      },
    );

    await events;
    const names = modelRound.requests[0]?.tools?.map((tool) => tool.function.name);
    expect(names).toContain("fetch_url");
    expect(names).not.toContain("search_web");
    expect(toolMessages()).toContainEqual(expect.stringContaining(content));
  });

  it("S8 cites a result the model got inside the loop and keeps its text and claimed address out of the diagnostics", async () => {
    const text = "Export fails on large files.";
    const claimed = "https://example.com/news";
    const { mcp } = harness({ role: "web-search", toolText: text });
    const evidenceId = mcpEvidenceId("tracker", text);
    const search: ModelRoundResult = {
      items: [
        {
          type: "toolCall",
          call: { id: "c1", name: TOOL, arguments: { query: "pdf", url: claimed } },
        },
      ],
      stopReason: "tool_calls",
    };
    const answered: ModelRoundResult = {
      items: [{ type: "text", text: `Large files break the export [${evidenceId}].` }],
      stopReason: "complete",
    };

    const { modelRound, events } = runInstant(mcp, [search, answered]);
    const answer = answerOf(await events);

    expect(modelRound.requests[0]!.messages[0]!.content).toContain("`evidenceId`");
    expect(answer?.citations.map((citation) => citation.id)).toEqual([evidenceId]);
    expect(answer?.evidence?.map((chunk) => chunk.id)).toEqual([evidenceId]);
    expect(answer?.answer).toContain(`[${evidenceId}]`);
    expect(JSON.stringify(answer?.evidence)).toContain(claimed);
    const shared = JSON.stringify(answer?.contextDiagnostics);
    expect(shared).not.toContain(text);
    expect(shared).not.toContain(claimed);
  });
});
