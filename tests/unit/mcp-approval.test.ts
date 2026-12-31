import { describe, expect, it, vi } from "vitest";

import type { McpApprovalDecision, McpApprovalRequest } from "@application/ports";
import { McpApprovalBroker } from "@application/use-cases/mcp";
import { MCP_TOOL_APPROVALS, mcpNeedsApproval } from "@core/mcp";

function approvalRequest(overrides: Partial<McpApprovalRequest> = {}): McpApprovalRequest {
  return {
    chatSessionId: "chat-a",
    callId: "call",
    serverId: "tracker",
    serverName: "Tracker",
    itemKind: "tool",
    itemName: "create_issue",
    arguments: {},
    readOnly: false,
    destructive: false,
    ...overrides,
  };
}

function track(promise: Promise<McpApprovalDecision>) {
  const state: { decision?: McpApprovalDecision } = {};
  void promise.then((decision) => (state.decision = decision));
  return state;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("mcpNeedsApproval", () => {
  it("asks in ask mode, skips read-only hints only where the user allowed them, never asks in allow-all", () => {
    expect(
      MCP_TOOL_APPROVALS.flatMap((mode) => [
        [mode, mcpNeedsApproval(mode, true), mcpNeedsApproval(mode, false)],
      ]),
    ).toEqual([
      ["ask", true, true],
      ["allow-read-only", false, true],
      ["allow-all", false, false],
    ]);
  });
});

describe("McpApprovalBroker", () => {
  it("declines on the user's choice, drops the request and ignores a repeated resolve", async () => {
    const broker = new McpApprovalBroker();
    const notified = vi.fn();
    broker.subscribe(() => {
      throw new Error("listener failed");
    });
    broker.subscribe(notified);
    const signal = new AbortController().signal;
    const removed = vi.spyOn(signal, "removeEventListener");
    const result = track(broker.request(approvalRequest(), signal));
    const [pending] = broker.pending("chat-a");
    expect([pending!.request.itemName, broker.pending("chat-b")]).toEqual(["create_issue", []]);
    expect(notified).toHaveBeenCalledTimes(1);

    broker.resolve(pending!.id, "decline");
    broker.resolve(pending!.id, "allow");
    broker.resolve("unknown", "allow");
    await flush();
    expect([
      result.decision,
      broker.pending("chat-a"),
      notified.mock.calls.length,
      removed.mock.calls.length,
    ]).toEqual(["decline", [], 2, 1]);
  });

  it("remembers allow-for-chat only for the exact chat, server, kind and item", async () => {
    const broker = new McpApprovalBroker();
    const signal = new AbortController().signal;
    const first = track(broker.request(approvalRequest({ callId: "1" }), signal));
    const second = track(broker.request(approvalRequest({ callId: "2" }), signal));
    const other = track(broker.request(approvalRequest({ itemName: "close_issue" }), signal));
    broker.resolve(broker.pending("chat-a")[0]!.id, "allow-for-chat");
    await flush();
    expect([first.decision, second.decision, other.decision]).toEqual([
      "allow",
      "allow",
      undefined,
    ]);
    await expect(broker.request(approvalRequest({ callId: "3" }), signal)).resolves.toBe("allow");

    broker.resolve(broker.pending("chat-a")[0]!.id, "allow");
    await flush();
    expect(other.decision).toBe("allow");
    for (const variant of [
      { itemName: "close_issue" },
      { chatSessionId: "chat-b" },
      { serverId: "mirror" },
      { itemKind: "prompt" as const },
    ]) {
      void broker.request(approvalRequest(variant), signal);
    }
    expect(
      ["chat-a", "chat-b"].flatMap((chat) =>
        broker
          .pending(chat)
          .map(({ request }) => [chat, request.serverId, request.itemKind, request.itemName]),
      ),
    ).toEqual([
      ["chat-a", "tracker", "tool", "close_issue"],
      ["chat-a", "mirror", "tool", "create_issue"],
      ["chat-a", "tracker", "prompt", "create_issue"],
      ["chat-b", "tracker", "tool", "create_issue"],
    ]);
  });

  it("declines a cancelled request, removes its abort listener and never queues an already aborted one", async () => {
    const broker = new McpApprovalBroker();
    const notified = vi.fn();
    broker.subscribe(notified);
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, "removeEventListener");
    const result = track(broker.request(approvalRequest(), controller.signal));
    const [pending] = broker.pending("chat-a");
    controller.abort();
    broker.resolve(pending!.id, "allow");
    await flush();
    expect([result.decision, broker.pending("chat-a"), removed.mock.calls.length]).toEqual([
      "decline",
      [],
      1,
    ]);

    notified.mockClear();
    await expect(broker.request(approvalRequest(), controller.signal)).resolves.toBe("decline");
    expect([broker.pending("chat-a"), notified.mock.calls]).toEqual([[], []]);
  });

  it("declineChat and dispose decline waiting requests and forget remembered permissions", async () => {
    const broker = new McpApprovalBroker();
    const signal = new AbortController().signal;
    void broker.request(approvalRequest(), signal);
    broker.resolve(broker.pending("chat-a")[0]!.id, "allow-for-chat");
    const waiting = track(broker.request(approvalRequest({ itemName: "close_issue" }), signal));
    const elsewhere = track(broker.request(approvalRequest({ chatSessionId: "chat-b" }), signal));

    broker.declineChat("chat-a");
    await flush();
    expect([waiting.decision, elsewhere.decision]).toEqual(["decline", undefined]);
    const again = track(broker.request(approvalRequest(), signal));
    expect(broker.pending("chat-a")).toHaveLength(1);

    broker.dispose();
    await flush();
    expect([again.decision, elsewhere.decision, broker.pending("chat-b")]).toEqual([
      "decline",
      "decline",
      [],
    ]);
    await expect(broker.request(approvalRequest(), signal)).resolves.toBe("decline");

    const servers = new McpApprovalBroker();
    const docs = approvalRequest({ serverId: "docs" });
    for (const request of [approvalRequest(), docs]) {
      void servers.request(request, signal);
      servers.resolve(servers.pending("chat-a")[0]!.id, "allow-for-chat");
    }
    const tracker = track(servers.request(approvalRequest({ itemName: "close_issue" }), signal));
    servers.forgetServer("tracker");
    await flush();
    expect(tracker.decision).toBe("decline");
    void servers.request(approvalRequest(), signal);
    expect(servers.pending("chat-a")).toHaveLength(1);
    await expect(servers.request(docs, signal)).resolves.toBe("allow");
  });
});
