import type { App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { presetFitsBudget, type ResearchState } from "@core/research/deepResearch";
import type { RegeneratePlanRequest } from "./researchCardContext";
import { turnKey } from "./researchCardActions";
import { RegeneratePlanModal } from "./RegeneratePlanModal";

interface RegenerateControllerOptions {
  app: App;
  t: Translate;
  getDirection(): TextDirection;
  getActiveResearch(sessionId: string): ResearchState | null;
  isRunning(sessionId: string): boolean;
  hasSentTurn(sessionId: string, key: string): boolean;
}

interface RegenerationDraft {
  revision: number;
  text: string;
}

/** Owns the view's open regeneration window and its drafts across transcript redraws. */
export class ResearchRegenerateController {
  private readonly drafts = new Map<string, Map<string, RegenerationDraft>>();
  private modal: RegeneratePlanModal | null = null;

  constructor(private readonly options: RegenerateControllerOptions) {}

  open(sessionId: string, request: RegeneratePlanRequest, rendered: ResearchState | null): void {
    const { researchId, planRevision, kind } = request;
    if (
      this.modal ||
      rendered?.researchId !== researchId ||
      rendered.plan?.revision !== planRevision ||
      rendered.pending?.kind !== kind ||
      this.options.isRunning(sessionId) ||
      this.options.hasSentTurn(sessionId, turnKey(rendered))
    ) {
      return;
    }
    const expectedRevision = rendered.revision;
    const decisionId = rendered.pending.decisionId;
    const drafts = this.drafts.get(sessionId) ?? new Map<string, RegenerationDraft>();
    this.drafts.set(sessionId, drafts);
    const draft = drafts.get(researchId);
    this.modal = new RegeneratePlanModal(this.options.app, {
      t: this.options.t,
      direction: this.options.getDirection(),
      draft: draft?.revision === planRevision ? draft.text : "",
      preset: rendered.plan.preset,
      budget: rendered.budget,
      replan: kind === "stale-plan",
      onDraft: (text) => {
        const active = this.options.getActiveResearch(sessionId);
        if (active?.researchId === researchId && (active.plan?.revision ?? 0) > planRevision) {
          return;
        }
        drafts.set(researchId, { revision: planRevision, text });
      },
      onConfirm: (instruction, preset) => {
        const active = this.options.getActiveResearch(sessionId);
        if (
          active?.researchId !== researchId ||
          active.phase !== rendered.phase ||
          active.plan?.revision !== planRevision ||
          active.pending?.kind !== kind ||
          active.pending.decisionId !== decisionId ||
          active.revision !== expectedRevision ||
          !presetFitsBudget(active.budget, preset) ||
          this.options.isRunning(sessionId) ||
          this.options.hasSentTurn(sessionId, turnKey(active))
        ) {
          return false;
        }
        request.send(instruction, preset);
        return true;
      },
      onClose: () => {
        this.modal = null;
      },
    });
    this.modal.open();
  }

  /** Discards the draft of a plan that has been replaced. */
  sync(sessionId: string, active: ResearchState | null): void {
    const drafts = this.drafts.get(sessionId);
    if (!drafts || !active?.plan) return;
    const draft = drafts.get(active.researchId);
    if (draft && draft.revision < active.plan.revision) drafts.delete(active.researchId);
  }

  close(): void {
    this.modal?.close();
  }

  dispose(): void {
    this.close();
    this.drafts.clear();
  }
}
