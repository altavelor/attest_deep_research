// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { App, View } from "../../support/obsidian";
import type { WorkspaceLeaf as ObsidianWorkspaceLeaf } from "obsidian";

import { ATTEST_CHAT_VIEW_TYPE, AttestChatView } from "@apps/obsidian/ui/chat/AttestChatView";
import type { McpApprovalDecision, McpApprovalRequest } from "@application/ports";
import { McpApprovalBroker } from "@application/use-cases/mcp";
import { eventually, settle } from "../../support/async";
import { chatInput } from "../../support/chatDocuments";
import { askedAt } from "../../support/chatReport";
import { idleChatViewServices } from "../../support/chatViewServices";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";

function createHarness() {
  const approvals = new McpApprovalBroker();
  const { services, manager, repository } = idleChatViewServices({ mcpApprovals: approvals });
  const app = new App();
  app.workspace.registerViewFactory(
    ATTEST_CHAT_VIEW_TYPE,
    (leaf) =>
      new AttestChatView(leaf as unknown as ObsidianWorkspaceLeaf, services) as unknown as View,
  );
  return { app, approvals, manager, repository };
}

async function openView(app: App) {
  const leaf = app.workspace.createLeaf();
  await leaf.setViewState({ type: ATTEST_CHAT_VIEW_TYPE, active: true });
  await settle();
  return { leaf, view: leaf.view as unknown as AttestChatView };
}

function ask(
  approvals: McpApprovalBroker,
  chatSessionId: string,
  args: Record<string, unknown>,
  overrides: Partial<McpApprovalRequest> = {},
): { decision?: McpApprovalDecision } {
  const request: McpApprovalRequest = {
    chatSessionId,
    callId: "call-1",
    serverId: "tracker",
    serverName: "Tracker",
    itemKind: "tool",
    itemName: "create_issue",
    itemTitle: "Create issue",
    arguments: args,
    readOnly: false,
    destructive: false,
    ...overrides,
  };
  const state: { decision?: McpApprovalDecision } = {};
  void approvals.request(request, new AbortController().signal).then((d) => (state.decision = d));
  return state;
}

function block(view: AttestChatView): HTMLElement {
  return view.contentEl.querySelector<HTMLElement>(".attest-chat__mcp-approvals")!;
}

function cards(view: AttestChatView): HTMLElement[] {
  return Array.from(block(view).querySelectorAll<HTMLElement>(".attest-mcp-approval"));
}

beforeEach(() => {
  installObsidianDomHelpers();
});

afterEach(() => {
  resetDom();
});

describe("MCP call approval cards in the chat view", () => {
  it("S1 draws the request of the displayed chat and allows it from the card", async () => {
    const harness = createHarness();
    const { view, leaf } = await openView(harness.app);
    const chatSessionId = harness.manager.listSessions()[0]!.sessionId;
    expect([block(view).classList.contains("is-hidden"), cards(view)]).toEqual([true, []]);

    const result = ask(harness.approvals, chatSessionId, { title: "Export fails" });
    const [card] = cards(view);
    expect([
      block(view).classList.contains("is-hidden"),
      card!.querySelector(".attest-mcp-approval__target")!.textContent,
      card!.querySelector(".attest-mcp-approval__tag")!.textContent,
      card!.querySelector("pre")!.textContent,
    ]).toEqual([
      false,
      "Tracker›create_issue— Create issue",
      "changes data",
      '{\n  "title": "Export fails"\n}',
    ]);

    card!.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
    await settle();
    expect([result.decision, cards(view)]).toEqual(["allow", []]);
    await leaf.detach();
  });

  it("S2 shows a chat's request only while that chat is displayed, also after the view reopens", async () => {
    const harness = createHarness();
    const probe = await openView(harness.app);
    const shown = harness.manager.listSessions()[0]!.sessionId;
    await probe.leaf.detach();
    harness.manager.update(shown, { messages: [askedAt(0)] });
    const first = await openView(harness.app);
    ask(harness.approvals, shown, {});
    expect(cards(first.view)).toHaveLength(1);

    first.view.contentEl.querySelector<HTMLButtonElement>('[aria-label="New chat"]')!.click();
    await settle();
    expect(cards(first.view)).toEqual([]);
    const other = harness.manager.listSessions().at(-1)!.sessionId;
    ask(harness.approvals, other, {});
    expect(cards(first.view)).toHaveLength(1);

    await first.leaf.detach();
    const second = await openView(harness.app);
    expect(cards(second.view).map((card) => card.dataset.approvalId)).toEqual(["mcp-approval-2"]);
    await second.leaf.detach();
  });

  it("S3 shows markup and hidden characters as text and tells when any argument is cut", async () => {
    const harness = createHarness();
    const { view, leaf } = await openView(harness.app);
    const chatSessionId = harness.manager.listSessions()[0]!.sessionId;
    const markup = "<img src=x onerror=alert(1)>";
    ask(
      harness.approvals,
      chatSessionId,
      { note: `${markup}\u202E`, long: "y".repeat(3000) },
      { serverName: "Tracker\u202Eevil", itemName: "list\u2066_issues" },
    );
    ask(harness.approvals, chatSessionId, {
      wide: Array.from({ length: 20 }, () => "z".repeat(1500)),
    });
    const [clipped, wide] = cards(view).map((card) => card.querySelector("pre")!.textContent!);
    expect([
      cards(view)[0]!.querySelectorAll("img").length,
      cards(view)[0]!.querySelector(".attest-mcp-approval__target")!.textContent,
      clipped!.includes(`${markup}\\u202E`),
      clipped!.endsWith(`"${"y".repeat(2000)}…"\n}\nArguments truncated`),
      wide!.length < 20_100,
      wide!.endsWith("Arguments truncated"),
    ]).toEqual([0, "Tracker\\u202Eevil›list\\u2066_issues— Create issue", true, true, true, true]);
    await leaf.detach();
  });

  it("S4 declines a waiting request and forgets the chat's permissions when the chat is deleted", async () => {
    const harness = createHarness();
    const saved = await harness.repository.saveChat(chatInput());
    const { view, leaf } = await openView(harness.app);
    const sessionId = harness.manager.adoptChat(saved, saved.chatSettings).sessionId;
    ask(harness.approvals, sessionId, {});
    harness.approvals.resolve(harness.approvals.pending(sessionId)[0]!.id, "allow-for-chat");
    const waiting = ask(harness.approvals, sessionId, {}, { itemName: "close_issue" });

    view.contentEl.querySelectorAll<HTMLButtonElement>(".attest-chat__icon-button")[0]!.click();
    await settle();
    view.contentEl.querySelector<HTMLButtonElement>(".attest-chat__saved-action--delete")!.click();
    await eventually(() => expect(waiting.decision).toBe("decline"));
    ask(harness.approvals, sessionId, {});
    expect(harness.approvals.pending(sessionId)).toHaveLength(1);
    await leaf.detach();
  });
});
