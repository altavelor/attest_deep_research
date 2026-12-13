import { firstJsonObject } from "./planDraft";
import { discoveryText } from "./discoveryBounds";
import { REPORT_REVIEW_LIMITS } from "./limits";
import { readReportBlockData } from "./reportBlocks";
import { isResearchId } from "./planValidation";
import { repeatedFigures } from "./reportRepetition";
import { applyReportFixes } from "./reportFix";
import type { ReportRemark, ResearchReportReview } from "./reportReviewTypes";
import type { ResearchPreset, ResearchState, ResearchTransition } from "./types";

export type { ReportRemark, ReportReviewRound, ResearchReportReview } from "./reportReviewTypes";

export { REPORT_REVIEW_LIMITS };

export const MAX_REPORT_REMARKS = 6;
export const MAX_REPORT_DRAFT_CHARS = 60_000;
export const MAX_REMARK_TEXT_CHARS = 600;
export const MAX_REMARK_TITLE_CHARS = 200;
export const MAX_SIGNAL_TOKENS = 8;

export interface SectionSignal {
  section: number;
  cited: number;
  unopened: readonly string[];
  repeated?: string[];
}

export interface ReportReviewChoice {
  items: readonly string[];
}

const CONTROL_CHARACTERS =
  /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu;
const CITATION_TOKEN = /\[(source-\d+:revision-\d+)\]/gu;
const BLOCK_CITATION = /^source-\d+:revision-\d+$/u;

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
 * Counts the distinct citation tokens of every section, those its chart and block fences name
 * included, and lists at most eight of them that the set of unopened tokens holds. A section also
 * lists the figures it repeats from two or more other sections. Sections are numbered from 1.
 */
export function sectionSignals(
  sections: readonly string[],
  unopenedTokens: ReadonlySet<string>,
): SectionSignal[] {
  const repeated = new Map(
    repeatedFigures(sections).map(({ section, figures }) => [section, figures]),
  );
  return sections.map((text, index) => {
    const figures = repeated.get(index + 1);
    const tokens = citedTokens(text);
    return {
      section: index + 1,
      cited: tokens.length,
      unopened: tokens.filter((token) => unopenedTokens.has(token)).slice(0, MAX_SIGNAL_TOKENS),
      ...(figures ? { repeated: figures } : {}),
    };
  });
}

function citedTokens(section: string): string[] {
  const written = [...section.matchAll(CITATION_TOKEN)].map((match) => match[1]!);
  const named = readReportBlockData(section).flatMap(({ citationIds }) =>
    citationIds.map((id) => id.trim()).filter((id) => BLOCK_CITATION.test(id)),
  );
  return [...new Set([...written, ...named])];
}

/** Tells whether the preset still allows a review round and the review is not finished. */
export function reportReviewDue(preset: ResearchPreset, review: ResearchReportReview): boolean {
  return !review.done && review.rounds.length < REPORT_REVIEW_LIMITS[preset].rounds;
}

/** Reads the untrusted choice of a report review decision, or returns null when it is malformed. */
export function parseReportReviewChoice(value: unknown): ReportReviewChoice | null {
  if (typeof value !== "object" || value === null) return null;
  const { items } = value as Record<string, unknown>;
  return Array.isArray(items) && items.every(isResearchId) ? { items: [...items] } : null;
}

/**
 * Answers the fixes the last review round proposes as the next state revision: the chosen ones
 * become plan branches, and a choice of none marks the round declined. A choice naming a branch
 * that was not offered, or made when nothing is offered, is refused.
 */
export function applyReportReviewChoice(
  state: ResearchState,
  choice: ReportReviewChoice,
  now: string,
): ResearchTransition {
  const review = state.reportReview;
  const last = review?.rounds.at(-1);
  if (!review || !last?.proposal) return unofferedFix();
  const { proposal, ...round } = last;
  const chosen = proposal.filter((fix) => choice.items.includes(fix.branch.branchId));
  if (!choice.items.every((id) => chosen.some((fix) => fix.branch.branchId === id))) {
    return unofferedFix();
  }
  const declined = chosen.length === 0;
  const answered: ResearchState = {
    ...state,
    revision: state.revision + 1,
    pending: null,
    reportReview: {
      ...review,
      rounds: [...review.rounds.slice(0, -1), declined ? { ...round, declined: true } : round],
    },
    updatedAt: now,
  };
  return { ok: true, state: declined ? answered : applyReportFixes(answered, chosen, now) };
}

function unofferedFix(): ResearchTransition {
  return {
    ok: false,
    code: "research-invalid-decision",
    message: "The decision names a fix the review does not offer.",
  };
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
