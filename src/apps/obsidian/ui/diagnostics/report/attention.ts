import { DeepResearchDiagnostics, DeepResearchWorkDiagnostic } from "@core/diagnostics";
import { qualityItems } from "./attentionQuality";
import { runItems } from "./attentionRuns";
import { recordsOf, textOf } from "./rowReaders";
import { RunFlow, Finding } from "./types";

export type AttentionSeverity = "error" | "warning" | "info";

export interface AttentionItem {
  severity: AttentionSeverity;
  code: string;
  title: string;
  detail: string;
  anchor?: string;
}

export const SEVERITY_RANK: Record<AttentionSeverity, number> = { error: 0, warning: 1, info: 2 };
const RESEARCH_ANCHOR = "dr-deep-research";
const BRANCHES_ANCHOR = "dr-branches";
const FINDING_ANCHORS: Partial<Record<Finding["affectedSection"], string>> = {
  preflight: "dr-input",
  request: "dr-input",
};

/** Lists every problem of the run, errors first, then warnings, then info, keeping the original order inside a severity. */
export function attentionItems(report: RunFlow): AttentionItem[] {
  const items = [
    ...findingItems(report.findings?.findings),
    ...researchItems(report.deepResearch),
    ...qualityAttention(report),
  ];
  return items.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

function qualityAttention(report: RunFlow): AttentionItem[] {
  const items: AttentionItem[] = [];
  const add = (
    severity: AttentionSeverity,
    code: string,
    title: string,
    detail: string,
    anchor: string,
  ) => items.push({ severity, code, title, detail, ...(anchor ? { anchor } : {}) });
  qualityItems(report, add);
  runItems(report, add);
  return items;
}

function findingItems(findings: readonly Finding[] | undefined): AttentionItem[] {
  return (findings ?? []).map((finding) => ({
    severity: finding.severity,
    code: finding.code,
    title: finding.title,
    detail: finding.detail,
    anchor: FINDING_ANCHORS[finding.affectedSection],
  }));
}

function researchItems(research: DeepResearchDiagnostics | null | undefined): AttentionItem[] {
  if (!research) return [];
  const items: AttentionItem[] = [];
  const add: Add = (severity, code, title, detail, anchor = RESEARCH_ANCHOR) =>
    items.push({ severity, code, title, detail, anchor });
  const addForBranches: Add = (severity, code, title, detail) =>
    add(severity, code, title, detail, BRANCHES_ANCHOR);
  if (research.terminalReason) {
    add("error", "research-terminal", "Research ended early", research.terminalReason);
  }
  if (research.summaryFailure) {
    add("error", "summary-failed", "Summary failed", research.summaryFailure);
  }
  for (const work of recordsOf(research.works)) {
    workItems(work as unknown as DeepResearchWorkDiagnostic, research.phaseAfter, addForBranches);
  }
  budgetItem(research, add);
  reviewItem(research, add);
  const lastCycle = recordsOf(research.cycleDecisions).at(-1);
  if (lastCycle?.decision === "exhausted") {
    add(
      "warning",
      "cycles-exhausted",
      "Discovery cycles exhausted",
      textOf(lastCycle.reason) ?? "",
    );
  }
  const open = recordsOf(research.hypotheses).filter((item) => item.status === "inconclusive");
  if (open.length > 0) {
    add("warning", "hypotheses-open", "Inconclusive hypotheses", String(open.length));
  }
  if (research.omittedWorks > 0) {
    addForBranches(
      "info",
      "works-omitted",
      "Works omitted from diagnostics",
      String(research.omittedWorks),
    );
  }
  return items;
}

type Add = (
  severity: AttentionSeverity,
  code: string,
  title: string,
  detail: string,
  anchor?: string,
) => void;

function workItems(work: DeepResearchWorkDiagnostic, phaseAfter: string | null, add: Add): void {
  const reason = textOf(work.terminalReason) ?? String(work.workId);
  const label = `${work.branchId} (${work.workId})`;
  if (work.state === "failed") add("error", "branch-failed", `Branch failed: ${label}`, reason);
  if (work.state === "skipped")
    add("warning", "branch-skipped", `Branch skipped: ${label}`, reason);
  if (work.state === "blocked")
    add("warning", "branch-blocked", `Branch blocked: ${label}`, reason);
  const settled = phaseAfter === "completed" || phaseAfter === "failed";
  if (settled && (work.state === "pending" || work.state === "running")) {
    add("warning", "work-unfinished", `Work unfinished: ${label}`, work.workId);
  }
  if (work.partial) add("warning", "branch-partial", `Partial finding: ${label}`, work.workId);
  if (work.findingChars > 0 && work.citationTokens === 0) {
    add("warning", "finding-uncited", `Finding without citations: ${label}`, work.workId);
  }
  for (const run of recordsOf(work.runs)) {
    const error = textOf(run.error);
    if (error)
      add("warning", "attempt-error", `Attempt ${String(run.attempt)} failed: ${label}`, error);
  }
}

function budgetItem(research: DeepResearchDiagnostics, add: Add): void {
  const closed = research.budget?.closedReason;
  if (!closed) return;
  const detail = [closed, research.budget?.closedDimension].filter(Boolean).join(" ");
  add(closed === "user" ? "info" : "warning", "budget-closed", "Budget closed", detail);
}

function reviewItem(research: DeepResearchDiagnostics, add: Add): void {
  const lost = recordsOf(research.review?.calls).filter(
    (call) => call.outcome !== "ok" && call.outcome !== "no-remarks",
  );
  if (lost.length === 0) return;
  add(
    "warning",
    "review-call-lost",
    "Review call lost",
    lost
      .map((call) => `${String(call.kind)} round ${String(call.round)}: ${String(call.outcome)}`)
      .join("; "),
  );
}
