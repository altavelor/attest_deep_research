import { MAX_BRANCH_CLAIMS, MAX_BRANCH_CLAIM_CHARS, type BranchClaim } from "./branchClaims";
import { MAX_CLAIM_QUOTE_CHARS, MAX_CLAIM_TOKENS } from "./verification";

const MAX_TOKEN_CHARS = 200;

/** Reads the stored claims of a finding, or returns undefined when the list or an entry is malformed. */
export function readBranchClaims(value: unknown): BranchClaim[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_BRANCH_CLAIMS) return undefined;
  const claims = value.map(readClaim);
  return claims.includes(undefined) ? undefined : (claims as BranchClaim[]);
}

function readClaim(value: unknown): BranchClaim | undefined {
  if (
    !isRecord(value) ||
    !isBoundedText(value.text, MAX_BRANCH_CLAIM_CHARS) ||
    !Array.isArray(value.citationTokens) ||
    value.citationTokens.length === 0 ||
    value.citationTokens.length > MAX_CLAIM_TOKENS ||
    !value.citationTokens.every((token) => isBoundedText(token, MAX_TOKEN_CHARS)) ||
    !(value.quote === null || isBoundedText(value.quote, MAX_CLAIM_QUOTE_CHARS)) ||
    !(
      value.quoteTokens === undefined ||
      (value.quote !== null && isSubset(value.quoteTokens, value.citationTokens))
    )
  ) {
    return undefined;
  }
  return {
    text: value.text,
    citationTokens: [...(value.citationTokens as string[])],
    quote: value.quote,
    ...(value.quoteTokens === undefined
      ? {}
      : { quoteTokens: [...(value.quoteTokens as string[])] }),
  };
}

function isSubset(value: unknown, of: readonly unknown[]): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= of.length &&
    value.every((entry) => of.includes(entry))
  );
}

function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
