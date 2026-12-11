import { firstJsonObject } from "./planDraft";
import { discoveryText } from "./discoveryBounds";
import type { ReportRemark, ResearchReportReview } from "./reportReviewTypes";
import type { ResearchPreset } from "./types";

export type { ReportRemark, ReportReviewRound, ResearchReportReview } from "./reportReviewTypes";

export const REPORT_REVIEW_LIMITS: Readonly<
  Record<ResearchPreset, { rounds: number; fixBranches: number }>
> = {
  conservative: { rounds: 0, fixBranches: 0 },
  balanced: { rounds: 2, fixBranches: 3 },
  thorough: { rounds: 4, fixBranches: 3 },
};

export const MAX_REPORT_REMARKS = 6;
export const MAX_REPORT_DRAFT_CHARS = 60_000;
export const MAX_REMARK_TEXT_CHARS = 600;
export const MAX_REMARK_TITLE_CHARS = 200;
export const MAX_SIGNAL_TOKENS = 8;

export interface SectionSignal {
  section: number;
  cited: number;
  unopened: readonly string[];
}

const CONTROL_CHARACTERS =
  /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu;
const CITATION_TOKEN = /\[(source-\d+:revision-\d+)\]/gu;

/**
 * Reads the reviewer's reply into at most six remarks. Returns null when the reply holds no JSON
 * object with a `remarks` array, and drops entries without a valid section or problem. A quote the
 * section does not contain is dropped from its remark, and a research remark without a title and
 * a task becomes a rewrite.
 */
export function parseReportRemarks(
  reply: string,
  sections: readonly string[],
  createId: (prefix: string) => string,
): ReportRemark[] | null {
  const raw = firstJsonObject(reply);
  if (!raw || !Array.isArray(raw.remarks)) return null;
  const collapsed = new Map<number, string>();
  const sectionText = (section: number): string => {
    if (!collapsed.has(section)) collapsed.set(section, collapse(sections[section - 1]!));
    return collapsed.get(section)!;
  };
  const remarks: ReportRemark[] = [];
  for (const entry of raw.remarks as unknown[]) {
    if (remarks.length >= MAX_REPORT_REMARKS) break;
    if (typeof entry !== "object" || entry === null) continue;
    const value = entry as Record<string, unknown>;
    const section = value.section;
    if (
      !Number.isInteger(section) ||
      (section as number) < 1 ||
      (section as number) > sections.length
    ) {
      continue;
    }
    const problem = boundedText(value.problem, MAX_REMARK_TEXT_CHARS);
    if (problem === "") continue;
    const title = boundedText(value.title, MAX_REMARK_TITLE_CHARS);
    const task = boundedText(value.task, MAX_REMARK_TEXT_CHARS);
    remarks.push({
      remarkId: createId("remark"),
      section: section as number,
      quote: containedQuote(value.quote, sectionText(section as number)),
      problem,
      needs: value.needs === "research" && title !== "" && task !== "" ? "research" : "rewrite",
      title,
      task,
    });
  }
  return remarks;
}

/**
 * Counts the distinct citation tokens of every section and lists, at most eight per section, those
 * of them that the set of unopened tokens holds. Sections are numbered from 1.
 */
export function sectionSignals(
  sections: readonly string[],
  unopenedTokens: ReadonlySet<string>,
): SectionSignal[] {
  return sections.map((text, index) => {
    const tokens = [...new Set([...text.matchAll(CITATION_TOKEN)].map((match) => match[1]!))];
    return {
      section: index + 1,
      cited: tokens.length,
      unopened: tokens.filter((token) => unopenedTokens.has(token)).slice(0, MAX_SIGNAL_TOKENS),
    };
  });
}

/** Tells whether the preset still allows a review round and the review is not finished. */
export function reportReviewDue(preset: ResearchPreset, review: ResearchReportReview): boolean {
  return !review.done && review.rounds.length < REPORT_REVIEW_LIMITS[preset].rounds;
}

function containedQuote(value: unknown, section: string): string | null {
  const quote = boundedText(value, Number.POSITIVE_INFINITY);
  if (quote === "" || !section.includes(quote)) return null;
  return discoveryText(quote, MAX_REMARK_TEXT_CHARS);
}

function boundedText(value: unknown, max: number): string {
  return typeof value === "string" ? discoveryText(value.replace(CONTROL_CHARACTERS, ""), max) : "";
}

function collapse(text: string): string {
  return text.replace(/\s+/gu, " ");
}
