import { markdownCitationOccurrences } from "../answerAnalysis";
import {
  MAX_CLAIM_QUOTE_CHARS,
  MAX_CLAIM_TOKENS,
  MIN_CLAIM_QUOTE_CHARS,
  containedQuote,
} from "./verification";

export const MAX_BRANCH_CLAIMS = 8;
export const MAX_BRANCH_CLAIM_CHARS = 300;
export const MAX_CLAIMS_INSTRUCTION_CHARS = 600;

const CLAIMS_HEADING = "KEY CLAIMS";
const CLAIM_BULLET = "- ";
const QUOTE_SEPARATOR = "||";

export const BRANCH_CLAIMS_INSTRUCTION =
  `After the findings, add a line containing only ${CLAIMS_HEADING}, ` +
  `followed by at most ${MAX_BRANCH_CLAIMS} lines of this form:\n` +
  `${CLAIM_BULLET}<claim> [source] ${QUOTE_SEPARATOR} “<exact quote from that source>”\n` +
  "Replace [source] with the citation of the source as the findings write it. " +
  "A claim line cites at most three sources. " +
  `Copy the quote word for word, ${MIN_CLAIM_QUOTE_CHARS} to ${MAX_CLAIM_QUOTE_CHARS} characters. ` +
  `Write the heading ${CLAIMS_HEADING} literally and never translate it, ` +
  "even when the findings are written in another language.";

export interface BranchClaim {
  text: string;
  citationTokens: readonly string[];
  quote: string | null;
}

/**
 * Reads the claim lines after the last claims heading of a finding, keeping those that state
 * something and cite a known source. A quote is kept only when a passage of the claim's own
 * sources contains it, and text, sources and claims are cut to their bounds.
 */
export function parseBranchClaims(
  findingText: string,
  passagesByToken: ReadonlyMap<string, readonly string[]>,
): BranchClaim[] {
  const lines = findingText.split("\n");
  const heading = claimsHeadingIndex(lines);
  if (heading < 0) return [];
  const labels = new Set(passagesByToken.keys());
  const claims: BranchClaim[] = [];
  for (let index = heading + 1; index < lines.length; index += 1) {
    if (claims.length === MAX_BRANCH_CLAIMS) break;
    const claim = claimOf(lines[index]!.trim(), labels, passagesByToken);
    if (claim) claims.push(claim);
  }
  return claims;
}

/**
 * Puts every claim line after the last claims heading into its own paragraph, so that citation
 * density rules, which work within a paragraph, judge each claim alone. A text without the heading
 * is returned unchanged.
 */
export function separateClaimLines(findingText: string): string {
  const lines = findingText.split("\n");
  const heading = claimsHeadingIndex(lines);
  if (heading < 0) return findingText;
  return lines
    .map((line, index) =>
      index > heading && isClaimLine(line.trim()) && lines[index - 1] !== "" ? `\n${line}` : line,
    )
    .join("\n");
}

function claimsHeadingIndex(lines: readonly string[]): number {
  return lines.map((line) => line.trim()).lastIndexOf(CLAIMS_HEADING);
}

function isClaimLine(line: string): boolean {
  return line.startsWith(CLAIM_BULLET);
}

/** Reads one claim line, whose quote follows the first separator after its first source. */
function claimOf(
  line: string,
  labels: ReadonlySet<string>,
  passagesByToken: ReadonlyMap<string, readonly string[]>,
): BranchClaim | null {
  if (!isClaimLine(line)) return null;
  const sources = markdownCitationOccurrences(line, labels);
  const first = sources[0];
  if (!first) return null;
  const separator = line.indexOf(QUOTE_SEPARATOR, first.index + first.length);
  const end = separator < 0 ? line.length : separator;
  const stated = sources.filter((source) => source.index < end);
  let text = "";
  let copiedUpTo = CLAIM_BULLET.length;
  for (const source of stated) {
    text += line.slice(copiedUpTo, source.index).trimEnd();
    copiedUpTo = source.index + source.length;
  }
  text = cutClaimText(`${text}${line.slice(copiedUpTo, end)}`.trim());
  if (text === "") return null;
  const citationTokens = [...new Set(stated.map((source) => source.label))].slice(
    0,
    MAX_CLAIM_TOKENS,
  );
  return {
    text,
    citationTokens,
    quote:
      separator < 0
        ? null
        : verifiedQuote(
            line.slice(separator + QUOTE_SEPARATOR.length).trim(),
            citationTokens.flatMap((token) => passagesByToken.get(token)!),
          ),
  };
}

/**
 * Returns the stated quote when a passage contains it, or null otherwise. Its whitespace runs are
 * collapsed first, so that padding cannot take up the stored length, and the cut never leaves half
 * a character.
 */
function verifiedQuote(stated: string, passages: readonly string[]): string | null {
  const quote = containedQuote(unquoted(stated).replace(/\s+/gu, " "), passages);
  return quote === null ? null : withoutHalfCharacter(quote);
}

/** Returns what the outer quote marks enclose, or the whole text when it does not open with one. */
function unquoted(text: string): string {
  return /^["“](.*)["”]/u.exec(text)?.[1] ?? text;
}

function cutClaimText(text: string): string {
  return withoutHalfCharacter(text.slice(0, MAX_BRANCH_CLAIM_CHARS)).trimEnd();
}

function withoutHalfCharacter(text: string): string {
  return text.replace(/[\ud800-\udbff]$/, "");
}
