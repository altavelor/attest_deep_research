import type { ChatDisplayMessage } from "@core/conversation";
import { DEFAULT_LOCALE } from "@core/i18n";
import type { Translate } from "@adapters/i18n";
import type { ChatTranscriptOptions } from "./ChatTranscript";
import { formatStepDuration } from "./workflow/index";

/**
 * Builds the tooltip text with the tokens an answer used and, when known, how long it reasoned;
 * stored counts that are not non-negative integers give no text.
 */
export function messageTotalsTitle(
  message: ChatDisplayMessage,
  t: Translate,
  locale: string,
): string | undefined {
  const usage: unknown = message.role === "assistant" ? message.usage : undefined;
  if (typeof usage !== "object" || usage === null) return undefined;
  const { inputTokens, outputTokens } = usage as Record<string, unknown>;
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) return undefined;
  const format = new Intl.NumberFormat(locale);
  const tokens = t("chat.message.tokens", {
    input: format.format(inputTokens),
    output: format.format(outputTokens),
  });
  const durationMs: unknown = message.researchProgress?.reasoning?.durationMs;
  return typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0
    ? `${tokens} · ${formatStepDuration(durationMs, locale)}`
    : tokens;
}

/** Sets or removes the totals tooltip on the header of an existing message without rebuilding it. */
export function renderMessageTotals(
  messageEl: HTMLElement,
  message: ChatDisplayMessage,
  options: Pick<ChatTranscriptOptions, "t" | "locale">,
): void {
  const header = messageEl.querySelector(".attest-chat__message-header");
  if (!header) return;
  const title = messageTotalsTitle(message, options.t, options.locale ?? DEFAULT_LOCALE);
  if (title === undefined) header.removeAttribute("title");
  else header.setAttribute("title", title);
}

function isTokenCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
