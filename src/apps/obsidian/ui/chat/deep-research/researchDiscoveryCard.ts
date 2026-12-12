import {
  reportedHypotheses,
  type ResearchDiscovery,
  type ResearchHypothesis,
} from "@core/research/deepResearch";
import type { ResearchCardContext } from "./researchCardContext";

type HypothesisRowStatus = ResearchHypothesis["status"] | "awaiting";

/**
 * Renders the hypotheses a stored research holds inside its hypothesis stage: one row per current
 * or disconfirmed hypothesis with its settled status or its wait for an observation, and the
 * research notes. A finished stage shows one summary line; every model text is rendered as plain
 * text.
 */
export function renderHypotheses(
  bodyEl: HTMLElement,
  discovery: ResearchDiscovery,
  context: ResearchCardContext,
  finished: boolean,
): void {
  const { t } = context;
  const hypotheses = reportedHypotheses(discovery.hypotheses);
  if (hypotheses.length === 0 && (finished || discovery.cycles.at(-1)?.decision !== "continue")) {
    bodyEl.createDiv({
      cls: "attest-research-stage__sub is-muted",
      text: t("chat.deepResearch.discovery.none"),
    });
    return;
  }
  if (finished) {
    const count = (status: ResearchHypothesis["status"]): number =>
      hypotheses.filter((entry) => entry.status === status).length;
    bodyEl.createDiv({
      cls: "attest-research-stage__sub",
      text: t("chat.deepResearch.progress.hypothesesDone", {
        count: hypotheses.length,
        supported: count("supported"),
        disconfirmed: count("disconfirmed"),
      }),
    });
    return;
  }
  const listEl = bodyEl.createEl("ul", { cls: "attest-research-stage__items" });
  for (const hypothesis of hypotheses) {
    const status = hypothesisStatus(discovery, hypothesis);
    const itemEl = listEl.createEl("li", {
      cls: `attest-research-stage__item is-${status}`,
      attr: {
        title: t("chat.deepResearch.discovery.alternative", {
          alternative: hypothesis.alternative,
        }),
      },
    });
    itemEl.createSpan({
      cls: "attest-research-stage__item-status",
      text: t(`chat.deepResearch.hypothesis.${status}`),
    });
    itemEl.createSpan({ cls: "attest-research-stage__item-text", text: hypothesis.claim });
  }
  if (listEl.childElementCount === 0) listEl.remove();
  if (discovery.notes.length === 0) return;
  const notesEl = bodyEl.createEl("details", { cls: "attest-research-card__notes" });
  notesEl.createEl("summary", {
    text: t("chat.deepResearch.discovery.notes", { count: discovery.notes.length }),
  });
  const notesList = notesEl.createEl("ol", { cls: "attest-research-card__branches" });
  for (const note of discovery.notes) {
    notesList.createEl("li", {
      cls: "attest-research-card__branch-notes",
      text: `${note.cycle} · ${note.attempted} → ${note.outcome} · ${note.decision} · ${note.nextAction}`,
    });
  }
}

function hypothesisStatus(
  discovery: ResearchDiscovery,
  hypothesis: ResearchHypothesis,
): HypothesisRowStatus {
  if (hypothesis.status !== "untested") return hypothesis.status;
  const test = discovery.tests
    .filter(
      (entry) =>
        entry.hypothesisId === hypothesis.hypothesisId &&
        entry.hypothesisRevision === hypothesis.revision,
    )
    .at(-1);
  return test?.status === "awaiting-input" ? "awaiting" : "untested";
}
