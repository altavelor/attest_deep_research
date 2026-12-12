import type { Translate } from "@adapters/i18n";
import type {
  DeepResearchBranchDiagnostic,
  DeepResearchDiagnostics,
  SubAgentSessionTrace,
} from "@core/diagnostics";
import { recordsOf } from "../../report/rowReaders";
import { card, dataTable, dl, sub } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ReportNode } from "../tree";
import { researchReviewNodes } from "./researchReview";
import { researchWebSourceTalliesNodes } from "./researchWebSourceTallies";

type Research = DeepResearchDiagnostics;

function entriesOf<T>(value: unknown): T[] {
  return recordsOf(value) as unknown as T[];
}

function shown(value: unknown): string {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "—";
}

/** Draws the Deep Research card with every recorded text kept as plain text, or null without research data. */
export function deepResearchNode(
  research: Research | null,
  sessions: readonly SubAgentSessionTrace[] = [],
  t?: Translate,
): ReportNode | null {
  if (!research) return null;
  return card(
    "Deep Research",
    [
      dl([
        ["Research", shown(research.researchId)],
        ["Turn", shown(research.turnKind)],
        ["Phase", `${shown(research.phaseBefore)} → ${shown(research.phaseAfter)}`],
        ["Terminal reason", shown(research.terminalReason)],
        ["Stop reason", shown(research.stopReason)],
        ["Summary failure", shown(research.summaryFailure)],
      ]),
      ...planNodes(research),
      ...researchReviewNodes(research.review, t),
      ...budgetNodes(research),
      ...hypothesisNodes(research),
      ...cycleNodes(research),
      ...researchWebSourceTalliesNodes(sessions, t),
    ],
    { id: SECTION_IDS.deepResearch },
  );
}

function planNodes(research: Research): ReportNode[] {
  if (!research.plan) return [];
  return [
    sub(`Plan revision ${research.plan.revision} · ${research.plan.preset}`),
    dataTable(
      ["Branch", "Title", "Scope", "Priority", "Enabled"],
      entriesOf<DeepResearchBranchDiagnostic>(research.plan.branches).map((branch) => [
        shown(branch.branchId),
        shown(branch.title),
        shown(branch.sourceScope),
        shown(branch.priority),
        shown(branch.enabled),
      ]),
    ),
  ];
}

function budgetNodes(research: Research): ReportNode[] {
  const { budget } = research;
  if (!budget) return [];
  return [
    sub("Budget"),
    dataTable(
      [],
      [
        ...budget.consumed.map((entry) => [
          entry.dimension,
          `${entry.used} / ${shown(entry.limit)}`,
        ]),
        ["activeMs", `${budget.activeMs} / ${shown(budget.activeLimitMs)}`],
      ],
    ),
    dl([
      ["Closed", `${shown(budget.closedReason)} ${shown(budget.closedDimension)}`],
      ["Open allocations", shown(budget.openAllocations)],
    ]),
  ];
}

function hypothesisNodes(research: Research): ReportNode[] {
  const hypotheses = entriesOf<Research["hypotheses"][number]>(research.hypotheses);
  if (hypotheses.length === 0) return [];
  return [sub("Hypotheses"), dl(hypotheses.map((entry) => [entry.hypothesisId, entry.status]))];
}

function cycleNodes(research: Research): ReportNode[] {
  const cycles = entriesOf<Research["cycleDecisions"][number]>(research.cycleDecisions);
  if (cycles.length === 0) return [];
  return [
    sub("Cycles"),
    dl(cycles.map((cycle) => [`Cycle ${cycle.ordinal}`, `${cycle.decision} · ${cycle.reason}`])),
  ];
}
