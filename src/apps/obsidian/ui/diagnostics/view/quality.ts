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
  "Read %",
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

function integrityNodes({ integrity, citedByReport }: Scorecard): ReportNode[] {
  if (integrity.unavailableCitations === null && integrity.removedCitations === null) {
    return [sub("Citation integrity"), notRecorded("citation integrity")];
  }
  return [
    sub("Citation integrity"),
    dl([
      ["Unavailable citations", shown(integrity.unavailableCitations)],
      ["Citations removed from the report", shown(integrity.removedCitations)],
      ["Findings without citations", String(integrity.uncitedFindings)],
      ...(citedByReport === null
        ? []
        : ([["Branches without cited sources", String(integrity.uncitedBranches)]] as const)),
    ]),
  ];
}

function coverageNodes(scorecard: Scorecard): ReportNode[] {
  const { statementCoveragePercent: coverage, citationsPer100Words: density } = scorecard;
  if (coverage === null && density === null) {
    return [sub("Statement coverage"), notRecorded("statement coverage")];
  }
  return [
    sub("Statement coverage"),
    dl([
      ["Sentences with a citation", coverage === null ? NONE : `${coverage}%`],
      ["Citations per 100 words", shown(density)],
    ]),
  ];
}

function verificationNodes({ verification }: Scorecard): ReportNode[] {
  if (!verification) return [sub("Verification"), notRecorded("verification")];
  return [
    sub("Verification"),
    dl([
      ["Supported", String(verification.supported)],
      ["Conflicted", String(verification.conflicted)],
      ["Unsupported", String(verification.unsupported)],
      ["Unresolved", String(verification.unresolved)],
      ["Objectives not covered", String(verification.uncoveredObjectives)],
      ...(verification.coveredObjectives === undefined
        ? []
        : ([["Objectives covered", String(verification.coveredObjectives)]] as const)),
    ]),
  ];
}

function efficiencyNodes({ efficiency, citedByReport }: Scorecard): ReportNode[] {
  const { tokensPerCitedSource, shallowBranches } = efficiency;
  if (tokensPerCitedSource === null && citedByReport === null) {
    return [sub("Efficiency"), notRecorded("efficiency")];
  }
  return [
    sub("Efficiency"),
    dl([
      [
        "Tokens per cited source",
        tokensPerCitedSource === null ? NONE : formatCount(tokensPerCitedSource),
      ],
      ["Shallow branches", shallowBranches.length === 0 ? NONE : shallowBranches.join(", ")],
    ]),
  ];
}
