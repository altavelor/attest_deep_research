import { createTranslator, type Translate } from "@adapters/i18n";
import type {
  ReviewCallDiagnostic,
  ReviewDiagnostics,
  ReviewRoundDiagnostic,
} from "@core/diagnostics";
import { DEFAULT_LOCALE } from "@core/i18n";
import { listOf, recordsOf } from "../../report/rowReaders";
import { dataTable, dl, panel, yesNo } from "../primitives";
import type { ReportNode } from "../tree";

const english = createTranslator(DEFAULT_LOCALE).t;

/** Draws the report review of a turn: its rounds with their remarks and the model calls with their outcomes, every recorded text as plain text. */
export function researchReviewNodes(
  review: ReviewDiagnostics | undefined,
  t: Translate = english,
): ReportNode[] {
  if (!review) return [];
  const rounds = recordsOf(review.rounds) as unknown as ReviewRoundDiagnostic[];
  const calls = recordsOf(review.calls) as unknown as ReviewCallDiagnostic[];
  return [
    panel(t("chat.deepResearch.diagnostic.review.title"), [
      dl([
        [t("chat.deepResearch.diagnostic.review.draft"), String(review.draftChars)],
        [t("chat.deepResearch.diagnostic.review.done"), yesNo(review.done === true)],
      ]),
      ...(rounds.length > 0
        ? [
            dataTable(
              [
                t("chat.deepResearch.diagnostic.review.round"),
                t("chat.deepResearch.diagnostic.review.remarks"),
                t("chat.deepResearch.diagnostic.review.branches"),
                t("chat.deepResearch.diagnostic.review.revised"),
                t("chat.deepResearch.diagnostic.review.declined"),
              ],
              rounds.map((round) => [
                String(round.round),
                String(recordsOf(round.remarks).length),
                listOf(round.branches).join(", ") || "—",
                yesNo(round.revised === true),
                yesNo(round.declined === true),
              ]),
            ),
          ]
        : []),
    ]),
    ...remarkNodes(rounds, t),
    panel(t("chat.deepResearch.diagnostic.review.calls"), [
      dataTable(
        [
          t("chat.deepResearch.diagnostic.review.kind"),
          t("chat.deepResearch.diagnostic.review.round"),
          t("chat.deepResearch.diagnostic.review.outcome"),
          t("chat.deepResearch.diagnostic.review.charsIn"),
          t("chat.deepResearch.diagnostic.review.charsOut"),
          t("chat.deepResearch.diagnostic.review.sections"),
        ],
        calls.map((call) => [
          String(call.kind),
          String(call.round),
          String(call.outcome),
          String(call.inputChars),
          String(call.outputChars),
          listOf(call.sections).join(", ") || "—",
        ]),
      ),
    ]),
  ];
}

function remarkNodes(rounds: readonly ReviewRoundDiagnostic[], t: Translate): ReportNode[] {
  const rows = rounds.flatMap((round) =>
    (recordsOf(round.remarks) as unknown as ReviewRoundDiagnostic["remarks"]).map((remark) => [
      String(round.round),
      String(remark.section),
      String(remark.needs),
      String(remark.problem),
    ]),
  );
  if (rows.length === 0) return [];
  return [
    panel(t("chat.deepResearch.diagnostic.review.remarks"), [
      dataTable(
        [
          t("chat.deepResearch.diagnostic.review.round"),
          t("chat.deepResearch.diagnostic.review.section"),
          t("chat.deepResearch.diagnostic.review.needs"),
          t("chat.deepResearch.diagnostic.review.problem"),
        ],
        rows,
      ),
    ]),
  ];
}
