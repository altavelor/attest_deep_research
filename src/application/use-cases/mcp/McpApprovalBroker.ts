import type { McpApprovalDecision, McpApprovalPort, McpApprovalRequest } from "@application/ports";

export interface McpPendingApproval {
  id: string;
  request: McpApprovalRequest;
}

export type McpApprovalChoice = "allow" | "allow-for-chat" | "decline";

interface PendingEntry extends McpPendingApproval {
  finish(decision: McpApprovalDecision): void;
}

function permissionKey(request: McpApprovalRequest): string {
  return JSON.stringify([request.serverId, request.itemKind, request.itemName]);
}

/**
 * Holds model-initiated MCP calls until the user answers them in the chat they
 * belong to. Only an explicit user choice allows a call; cancellation, chat
 * deletion and disposal decline it, and "allow for this chat" is kept in memory only.
 */
export class McpApprovalBroker implements McpApprovalPort {
  private readonly entries = new Map<string, PendingEntry>();
  private readonly allowed = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();
  private nextId = 0;
  private disposed = false;

  request(request: McpApprovalRequest, signal: AbortSignal): Promise<McpApprovalDecision> {
    if (this.disposed || signal.aborted) return Promise.resolve("decline");
    if (this.allowed.get(request.chatSessionId)?.has(permissionKey(request))) {
      return Promise.resolve("allow");
    }
    this.nextId += 1;
    const id = `mcp-approval-${this.nextId}`;
    return new Promise<McpApprovalDecision>((resolve) => {
      const onAbort = () => {
        if (this.entries.delete(id)) this.notify();
        signal.removeEventListener("abort", onAbort);
        resolve("decline");
      };
      this.entries.set(id, {
        id,
        request,
        finish: (decision) => {
          signal.removeEventListener("abort", onAbort);
          resolve(decision);
        },
      });
      signal.addEventListener("abort", onAbort);
      this.notify();
    });
  }

  pending(chatSessionId: string): McpPendingApproval[] {
    return [...this.entries.values()]
      .filter((entry) => entry.request.chatSessionId === chatSessionId)
      .map(({ id, request }) => ({ id, request }));
  }

  resolve(id: string, choice: McpApprovalChoice): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (choice !== "allow-for-chat") {
      this.settle([entry], choice);
      return;
    }
    const { chatSessionId } = entry.request;
    const key = permissionKey(entry.request);
    const permissions = this.allowed.get(chatSessionId) ?? new Set<string>();
    permissions.add(key);
    this.allowed.set(chatSessionId, permissions);
    this.settle(
      [...this.entries.values()].filter(
        (candidate) =>
          candidate.request.chatSessionId === chatSessionId &&
          permissionKey(candidate.request) === key,
      ),
      "allow",
    );
  }

  declineChat(chatSessionId: string): void {
    this.allowed.delete(chatSessionId);
    this.settle(
      [...this.entries.values()].filter((entry) => entry.request.chatSessionId === chatSessionId),
      "decline",
    );
  }

  /** Forgets "allow for this chat" of one server in every chat and declines its waiting calls, for when the profile no longer points at that server. */
  forgetServer(serverId: string): void {
    const prefix = JSON.stringify([serverId]).slice(0, -1) + ",";
    for (const permissions of this.allowed.values()) {
      for (const key of [...permissions]) if (key.startsWith(prefix)) permissions.delete(key);
    }
    this.settle(
      [...this.entries.values()].filter((entry) => entry.request.serverId === serverId),
      "decline",
    );
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    this.allowed.clear();
    this.settle([...this.entries.values()], "decline");
    this.listeners.clear();
  }

  private settle(entries: PendingEntry[], decision: McpApprovalDecision): void {
    if (entries.length === 0) return;
    for (const entry of entries) {
      this.entries.delete(entry.id);
      entry.finish(decision);
    }
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  }
}
