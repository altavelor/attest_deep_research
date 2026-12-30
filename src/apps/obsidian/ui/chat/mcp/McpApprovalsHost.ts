import type { Translate } from "@adapters/i18n";
import type { McpApprovalBroker } from "@application/use-cases/mcp";
import { renderMcpApprovalCards } from "./approvalCard";

export type McpApprovalsSource = Pick<McpApprovalBroker, "pending" | "resolve" | "subscribe">;

export interface McpApprovalsHostOptions {
  t: Translate;
  approvals: McpApprovalsSource;
  getSessionId(): string;
}

/**
 * Shows the pending MCP call approvals of the displayed chat under its transcript.
 * It listens to the broker only while the view is open and never draws into a
 * container that a newer render or the closed view has detached.
 */
export class McpApprovalsHost {
  private containerEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private shownCount = 0;

  constructor(private readonly options: McpApprovalsHostOptions) {}

  attach(): void {
    this.unsubscribe ??= this.options.approvals.subscribe(() => this.refresh());
  }

  mount(parentEl: HTMLElement): void {
    this.containerEl = parentEl.createDiv({
      cls: "attest-chat__mcp-approvals is-hidden",
      attr: { role: "group", "aria-live": "polite" },
    });
    this.shownCount = 0;
    this.refresh();
  }

  refresh(): void {
    const containerEl = this.containerEl;
    if (!containerEl?.isConnected || !this.unsubscribe) return;
    const { approvals, t } = this.options;
    const pending = approvals.pending(this.options.getSessionId());
    renderMcpApprovalCards(containerEl, {
      t,
      pending,
      onResolve: (id, choice) => approvals.resolve(id, choice),
    });
    if (this.shownCount === 0 && pending.length > 0) {
      containerEl.scrollIntoView?.({ block: "nearest" });
    }
    this.shownCount = pending.length;
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.containerEl = null;
    this.shownCount = 0;
  }
}
