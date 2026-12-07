import type { ChatMessage } from "@core/agent";

const CUT_ROUND_NUDGE =
  "Your last reply was cut by the output limit and was discarded. Do not call any tool. Write a " +
  "much shorter final answer now from the evidence already gathered, citing sources as instructed.";

/** Builds the user message that asks for a shorter final answer after a cut round. */
export function cutRoundMessage(): ChatMessage {
  return { role: "user", content: CUT_ROUND_NUDGE };
}

/**
 * Tells whether a round cut by the output limit may be retried: it is the first cut of the run,
 * its request was not a provider continuation, whose tool outputs cannot be sent again, and no
 * required tool is missing.
 */
export function canRetryCutRound(cut: {
  alreadyRetried: boolean;
  continuedRequest: boolean;
  missingRequiredTools: number;
}): boolean {
  return !cut.alreadyRetried && !cut.continuedRequest && cut.missingRequiredTools === 0;
}
