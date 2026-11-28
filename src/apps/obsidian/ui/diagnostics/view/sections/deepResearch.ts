import type { DeepResearchDiagnostics } from "@core/diagnostics";
import { collapsedCard, dataTable, dl, sub } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ReportNode, el } from "../tree";

type Research = DeepResearchDiagnostics;
type WorkRun = Research["works"][number]["runs"][number];

function shown(value: string | number | null | undefined): string {
  return String(value ?? "—");
}

/** Draws the Deep Research card with every recorded text kept as plain text, or null without research data. */
export function deepResearchNode(research: Research | null): ReportNode | null {
  if (!research) return null;
  return collapsedCard(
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
      ...budgetNodes(research),
      ...worksNodes(research),
      ...hypothesisNodes(research),
      ...cycleNodes(research),
      ...stageNodes(research),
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
      research.plan.branches.map((branch) => [
        branch.branchId,
        branch.title,
        branch.sourceScope,
        String(branch.priority),
        String(branch.enabled),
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
        ...budget.consumed.map((entry) => [entry.dimension, `${entry.used} / ${entry.limit}`]),
        ["activeMs", `${budget.activeMs} / ${shown(budget.activeLimitMs)}`],
      ],
    ),
    dl([
      ["Closed", `${shown(budget.closedReason)} ${shown(budget.closedDimension)}`],
      ["Open allocations", shown(budget.openAllocations)],
    ]),
  ];
}

function worksNodes(research: Research): ReportNode[] {
  if (research.works.length === 0) return [];
  const nodes: ReportNode[] = [
    sub("Works"),
    dataTable(
      ["Work", "Kind", "Branch", "Runner", "State", "Reason", "Attempts", "Finding", "Runs"],
      research.works.map((work) => [
        work.workId,
        work.kind,
        work.branchId,
        work.runner,
        work.state,
        shown(work.terminalReason),
        String(work.attempts),
        `${work.findingChars} chars · ${work.citationTokens} cites${work.partial ? " · partial" : ""}`,
        el("div", undefined, ...work.runs.map((run) => el("div", undefined, runLine(run)))),
      ]),
    ),
  ];
  if (research.omittedWorks > 0)
    nodes.push(el("p", "dr-note", `${research.omittedWorks} more omitted`));
  return nodes;
}

function runLine(run: WorkRun): string {
  const tools = run.tools ? ` · tools ${toolCounts(run.tools)}` : "";
  const child = run.childOutcome
    ? ` · child ${run.childOutcome}, ${run.childEvidence} evidence`
    : "";
  const error = run.error ? ` · ${run.error}` : "";
  return (
    `#${run.attempt} ${run.path} rounds ${shown(run.rounds)}/${run.allocatedRounds} ` +
    `searches ${shown(run.searches)}/${run.allocatedSearches} evidence ${shown(run.evidenceItems)}` +
    `${tools}${child}${error}`
  );
}

function hypothesisNodes(research: Research): ReportNode[] {
  if (research.hypotheses.length === 0) return [];
  return [
    sub("Hypotheses"),
    dl(research.hypotheses.map((entry) => [entry.hypothesisId, entry.status])),
  ];
}

function cycleNodes(research: Research): ReportNode[] {
  if (research.cycleDecisions.length === 0) return [];
  return [
    sub("Cycles"),
    dl(
      research.cycleDecisions.map((cycle) => [
        `Cycle ${cycle.ordinal}`,
        `${cycle.decision} · ${cycle.reason}`,
      ]),
    ),
  ];
}

function stageNodes(research: Research): ReportNode[] {
  if (!research.tokensByStage || research.tokensByStage.length === 0) return [];
  return [
    sub("Tokens by stage"),
    dataTable(
      ["Stage", "Input", "Output"],
      research.tokensByStage.map((entry) => [
        entry.stage,
        String(entry.inputTokens),
        String(entry.outputTokens),
      ]),
    ),
  ];
}

function toolCounts(tools: Record<string, number>): string {
  return Object.entries(tools)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ");
}
