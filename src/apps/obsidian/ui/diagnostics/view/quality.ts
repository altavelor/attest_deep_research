import { LOW_READ_PERCENT, FunnelRow, Scorecard } from "../report/quality";
import { formatCount } from "../report/format";
import { card, dataTable, dl, notRecorded, sub } from "./primitives";
import { SECTION_IDS } from "./sectionIds";
import { ReportNode, compact, el } from "./tree";

const NONE = "—";
const FUNNEL_HEADERS = [
  "Branch",
  "Found",
  "Admitted",
  "Dropped",
  "Opened",
  "Cited read %",
  "Cited by finding",
  "Unread",
];

/** Draws the Quality card: source funnel, citation integrity, statement coverage, verification and efficiency; null when nothing was recorded. */
export function qualityNode(scorecard: Scorecard): ReportNode | null {
  if (!hasData(scorecard)) return null;
  return card(
    "Quality",
    compact([
      ...funnelNodes(scorecard),
      ...integrityNodes(scorecard),
      ...coverageNodes(scorecard),
      ...verificationNodes(scorecard),
      ...efficiencyNodes(scorecard),
    ]),
    { id: SECTION_IDS.quality },
  );
}

function hasData(scorecard: Scorecard): boolean {
  const { integrity } = scorecard;
  return (
    scorecard.funnel.length > 0 ||
    scorecard.citedByReport !== null ||
    scorecard.verification !== null ||
    scorecard.statementCoveragePercent !== null ||
    integrity.unavailableCitations !== null
  );
}

function shown(value: number | null, suffix = ""): string {
  return value === null ? NONE : `${value}${suffix}`;
}

function warned(text: string, flagged: boolean): ReportNode | string {
  return flagged ? el("span", "dr-cell-warning", text) : text;
}

function funnelCells(row: FunnelRow): (ReportNode | string | number)[] {
  return [
    row.title,
    shown(row.found),
    shown(row.admitted),
    warned(shown(row.dropped), (row.dropped ?? 0) > 0),
    shown(row.opened),
    warned(
      shown(row.readPercent, "%"),
      row.readPercent !== null && row.readPercent < LOW_READ_PERCENT,
    ),
    row.citedByFinding,
    warned(shown(row.unread), (row.unread ?? 0) > 0),
  ];
}

function funnelNodes({ funnel, total, citedByReport }: Scorecard): ReportNode[] {
  const recorded = [...funnel, total].some(
    (row) => row.admitted !== null || row.opened !== null || row.unread !== null,
  );
  if (funnel.length === 0 || !recorded) return [sub("Source funnel"), notRecorded("source funnel")];
  return [
    sub("Source funnel"),
    dataTable(FUNNEL_HEADERS, [...funnel, total].map(funnelCells)),
    el(
      "p",
      "dr-muted",
      citedByReport === null
        ? "Sources cited by the report: not recorded"
        : `Sources cited by the report: ${citedByReport}`,
    ),
  ];
}

type Row = readonly [string, string];

function present(rows: readonly (Row | null)[]): Row[] {
  return rows.filter((row): row is Row => row !== null);
}

function group(title: string, rows: readonly (Row | null)[], missing: string): ReportNode[] {
  const shown = present(rows);
  return shown.length === 0 ? [sub(title), notRecorded(missing)] : [sub(title), dl(shown)];
}

function valued(label: string, value: number | null, suffix = ""): Row | null {
  return value === null ? null : [label, `${value}${suffix}`];
}

function integrityNodes({ integrity, citedByReport }: Scorecard): ReportNode[] {
  if (integrity.unavailableCitations === null && integrity.removedCitations === null) {
    return [sub("Citation integrity"), notRecorded("citation integrity")];
  }
  return group(
    "Citation integrity",
    [
      valued("Unavailable citations", integrity.unavailableCitations),
      valued("Citations removed from the report", integrity.removedCitations),
      ["Findings without citations", String(integrity.uncitedFindings)],
      citedByReport === null
        ? null
        : ["Branches without cited sources", String(integrity.uncitedBranches)],
    ],
    "citation integrity",
  );
}

function coverageNodes(scorecard: Scorecard): ReportNode[] {
  return group(
    "Statement coverage",
    [
      valued("Sentences with a citation", scorecard.statementCoveragePercent, "%"),
      valued("Citations per 100 words", scorecard.citationsPer100Words),
    ],
    "statement coverage",
  );
}

function verificationNodes({ verification }: Scorecard): ReportNode[] {
  if (!verification) return [sub("Verification"), notRecorded("verification")];
  return group(
    "Verification",
    [
      valued("Supported", verification.supported),
      valued("Conflicted", verification.conflicted),
      valued("Unsupported", verification.unsupported),
      valued("Unresolved", verification.unresolved),
      valued("Objectives not covered", verification.uncoveredObjectives),
      valued("Objectives covered", verification.coveredObjectives ?? null),
    ],
    "verification",
  );
}

function efficiencyNodes({ efficiency, citedByReport }: Scorecard): ReportNode[] {
  const { tokensPerCitedSource, shallowBranches } = efficiency;
  return group(
    "Efficiency",
    [
      tokensPerCitedSource !== null
        ? ["Tokens per cited source", formatCount(tokensPerCitedSource)]
        : citedByReport === 0
          ? ["Tokens per cited source", "no cited sources"]
          : null,
      shallowBranches.length === 0 ? null : ["Shallow branches", shallowBranches.join(", ")],
    ],
    "efficiency",
  );
}
