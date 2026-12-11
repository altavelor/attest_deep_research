import type { ChatMessage } from "@core/agent";
import { unusableAnswerText } from "./forcedAnswerSynthesis";

const MIN_ROUNDS_LEFT = 3;

export type AnswerReviewer = (context: { answerText: string; roundsLeft: number }) => string | null;

/** Tells whether a draft may be reviewed: once per run, with tools on and rounds left to act and answer again. */
export function reviewDue(state: {
  used: boolean;
  forceSynthesis: boolean;
  roundsLeft: number;
}): boolean {
  return !state.used && !state.forceSynthesis && state.roundsLeft >= MIN_ROUNDS_LEFT;
}

/** Holds the single review of a thinking run and the user message it adds to the next round. */
export class ThinkingAnswerReview {
  private used = false;
  private pending: ChatMessage[] = [];

  constructor(private readonly reviewAnswer?: AnswerReviewer) {}

  /**
   * Asks for a review of a usable draft and tells whether the run must go on with it. A draft whose
   * earlier rounds can no longer be sent to the model is not reviewed.
   */
  request(draft: {
    answerText: string;
    forceSynthesis: boolean;
    roundsLeft: number;
    historyKept: boolean;
  }): boolean {
    const { answerText, forceSynthesis, roundsLeft, historyKept } = draft;
    if (!this.reviewAnswer || !historyKept || unusableAnswerText(answerText)) return false;
    if (!reviewDue({ used: this.used, forceSynthesis, roundsLeft })) return false;
    const content = this.reviewAnswer({ answerText, roundsLeft });
    if (content === null) return false;
    this.used = true;
    this.pending = [{ role: "user", content }];
    return true;
  }

  takeMessages(): ChatMessage[] {
    return this.pending.splice(0);
  }
}
