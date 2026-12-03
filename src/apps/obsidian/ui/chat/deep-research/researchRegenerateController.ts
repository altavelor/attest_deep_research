import type { App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import type { ResearchState } from "@core/research/deepResearch";
import type { RegeneratePlanRequest } from "./researchCardContext";
import { turnKey } from "./researchCardActions";
import { RegeneratePlanModal } from "./RegeneratePlanModal";

interface RegenerateControllerOptions {
  app: App;
  t: Translate;
  getDirection(): TextDirection;
  getActiveResearch(): ResearchState | null;
  isRunning(): boolean;
  hasSentTurn(key: string): boolean;
}

/** Owns the view's open regeneration window and its drafts across transcript redraws. */
export class ResearchRegenerateController {
  private readonly drafts = new Map<string, { revision: number; text: string }>();
  private modal: RegeneratePlanModal | null = null;

  constructor(private readonly options: RegenerateControllerOptions) {}

  open(request: RegeneratePlanRequest, rendered: ResearchState | null): void {
    const { researchId, planRevision } = request;
    if (
      this.modal ||
      !rendered ||
      rendered.pending?.kind !== "plan" ||
      this.options.isRunning() ||
      this.options.hasSentTurn(turnKey(rendered))
    ) {
      return;
    }
    const expectedRevision = rendered.revision;
    const decisionId = rendered.pending.decisionId;
    const draft = this.drafts.get(researchId);
    this.modal = new RegeneratePlanModal(this.options.app, {
      t: this.options.t,
      direction: this.options.getDirection(),
      draft: draft?.revision === planRevision ? draft.text : "",
      onDraft: (text) => {
        const active = this.options.getActiveResearch();
        if (active?.researchId === researchId && (active.plan?.revision ?? 0) > planRevision) {
          return;
        }
        this.drafts.set(researchId, { revision: planRevision, text });
      },
      onConfirm: (instruction) => {
        const active = this.options.getActiveResearch();
        if (
          active?.researchId !== researchId ||
          active.phase !== "awaiting-approval" ||
          active.plan?.revision !== planRevision ||
          active.pending?.kind !== "plan" ||
          active.pending.decisionId !== decisionId ||
          active.revision !== expectedRevision ||
          this.options.isRunning() ||
          this.options.hasSentTurn(turnKey(active))
        ) {
          return false;
        }
        request.send(instruction);
        return true;
      },
      onClose: () => {
        this.modal = null;
      },
    });
    this.modal.open();
  }

  /** Discards the draft of a plan that has been replaced. */
  sync(active: ResearchState | null): void {
    if (!active?.plan) return;
    const draft = this.drafts.get(active.researchId);
    if (draft && draft.revision < active.plan.revision) this.drafts.delete(active.researchId);
  }

  close(): void {
    this.modal?.close();
  }

  dispose(): void {
    this.close();
    this.drafts.clear();
  }
}
