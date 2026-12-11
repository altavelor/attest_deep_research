import type { ChatMessage } from "@core/agent";
import { unusableAnswerText } from "./forcedAnswerSynthesis";

const MIN_ROUNDS_LEFT = 3;

export type AnswerReviewer = (context: { answerText: string; roundsLeft: number }) => string | null;

type EndedRun = { ok: true; answerText: string } | { ok: false; reason: string };

type RestoredRun<Run extends EndedRun> = Omit<Extract<Run, { ok: false }>, "ok" | "reason"> & {
  ok: true;
  answerText: string;
  restoredDraft: true;
};

/** Tells whether a draft may be reviewed: once per run, with tools on and rounds left to act and answer again. */
export function reviewDue(state: {
  used: boolean;
  forceSynthesis: boolean;
  roundsLeft: number;
}): boolean {
  return !state.used && !state.forceSynthesis && state.roundsLeft >= MIN_ROUNDS_LEFT;
}

/** Holds the single review of a thinking run: its message for the next round and the reviewed draft. */
export class ThinkingAnswerReview {
  private draft: string | undefined;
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
    if (!reviewDue({ used: this.draft !== undefined, forceSynthesis, roundsLeft })) return false;
    const content = this.reviewAnswer({ answerText, roundsLeft });
    if (content === null) return false;
    this.draft = answerText;
    this.pending = [{ role: "user", content }];
    return true;
  }

  takeMessages(): ChatMessage[] {
    return this.pending.splice(0);
  }

  /**
   * Ends a reviewed run with its draft, marked as restored, when the later rounds failed or gave no
   * usable answer. A cancelled run is returned unchanged.
   */
  settle<Run extends EndedRun>(run: Run, aborted: boolean): Run | RestoredRun<Run> {
    const answerText = this.draft;
    if (answerText === undefined || aborted) return run;
    if (run.ok) {
      return unusableAnswerText(run.answerText) ? { ...run, answerText, restoredDraft: true } : run;
    }
    const failed = run as Extract<Run, { ok: false }>;
    if (failed.reason === "cancelled") return run;
    const { ok: _ok, reason: _reason, ...stats } = failed;
    return { ...stats, ok: true, answerText, restoredDraft: true };
  }
}
