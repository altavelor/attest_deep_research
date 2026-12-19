import type { Translate } from "@adapters/i18n";
import type { ChatSessionState } from "@application/use-cases/chat";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import {
  CONTEXT_CRIT,
  CONTEXT_WARN,
  contextFillPercent,
  metricLevel,
} from "@core/chat/runMetricsMath";
import { chainRunSignals, runStateOf, type RunState } from "@core/chat/runStatus";
import { contextWindowStatus } from "./chatViewStatus";
import type { ContextWindowUsage } from "./contextWindowUsage";
import { researchStepText } from "./deep-research/researchActivityText";
import type { RunStatusLine, RunStatusView } from "./RunStatusLine";

interface RunStatusControllerOptions {
  session: () => ChatSessionState;
  t: Translate;
  locale: () => string;
  getContextWindowUsage: () => ContextWindowUsage | null;
  getLine: () => RunStatusLine | undefined;
  registerInterval: (id: number) => number;
  now?: () => number;
}

export class RunStatusController {
  private readonly now: () => number;
  private lastActivityAt: number;
  private sawRun = false;
  private interval: number | null = null;

  constructor(private readonly options: RunStatusControllerOptions) {
    this.now = options.now ?? (() => performance.now());
    this.lastActivityAt = this.now();
  }

  noteActivity(): void {
    this.lastActivityAt = this.now();
  }

  refresh(): void {
    const { getLine, session, t, locale, getContextWindowUsage, registerInterval } = this.options;
    const line = getLine();
    if (!line) return;
    const current = session();
    const running = isNonTerminalChatSessionStatus(current.status);
    if (running && this.interval === null) {
      if (!this.sawRun) this.noteActivity();
      this.interval = registerInterval(window.setInterval(() => this.refresh(), 1000));
    } else if (!running) {
      this.clearInterval();
    }
    this.sawRun ||= running;

    const assistant = current.messages.at(-1);
    const progress = assistant?.role === "assistant" ? assistant.researchProgress : undefined;
    const activityText = current.researchActivity
      ? researchStepText(current.researchActivity.step, t)
      : undefined;
    const elapsedMs = progress?.reasoning.durationMs;
    const state = runStateOf({
      status: this.sawRun ? current.status : "idle",
      ...chainRunSignals(progress),
      hasAnswerText: assistant?.role === "assistant" && assistant.content.length > 0,
      silentMs: this.now() - this.lastActivityAt,
      ...(activityText === undefined ? {} : { activityText }),
      ...(elapsedMs === undefined ? {} : { elapsedMs }),
    });
    const selectedLocale = locale();
    line.el.lang = selectedLocale;
    line.metricsEl.setAttribute("aria-label", t("chat.status.group.aria"));
    line.update({
      state,
      texts: statusTexts(state, t, selectedLocale),
      context: contextMetric(getContextWindowUsage(), running ? current.round : null, t),
    });
  }

  resetForChat(): void {
    this.clearInterval();
    this.sawRun = false;
    this.noteActivity();
    this.options.getLine()?.setNotice(null);
  }

  private clearInterval(): void {
    if (this.interval === null) return;
    window.clearInterval(this.interval);
    this.interval = null;
  }
}

function statusTexts(state: RunState, t: Translate, locale: string): RunStatusView["texts"] {
  const { kind, label, detail } = state;
  if (kind === "idle") return { label: "", detail: "" };
  if (label === null && detail?.kind === "text") {
    return { label: detail.text, detail: "" };
  }
  const heading = kind === "running" ? (label ?? "thinking") : kind;
  const count =
    detail && detail.kind !== "text"
      ? new Intl.NumberFormat(locale).format(detail.count)
      : undefined;
  return {
    label: t(`chat.status.state.${heading}`),
    detail:
      count !== undefined && detail && detail.kind !== "text"
        ? t(`chat.status.detail.${detail.kind}`, { count })
        : "",
  };
}

function contextMetric(
  usage: ContextWindowUsage | null,
  round: ChatSessionState["round"],
  t: Translate,
): RunStatusView["context"] {
  if (!usage || !Number.isFinite(usage.limitTokens) || usage.limitTokens <= 0) return null;
  const { limitTokens } = usage;
  const tokens = round ? round.lastInputTokens + round.lastOutputTokens : usage.estimatedTokens;
  if (!Number.isFinite(tokens)) return null;
  const { title, ariaLabel, usedPercent } = contextWindowStatus(tokens, limitTokens, t);
  const percent = round ? contextFillPercent(round, limitTokens) : usedPercent;
  if (percent === null || !Number.isFinite(percent)) return null;
  return {
    percent,
    level: metricLevel(percent / 100, CONTEXT_WARN, CONTEXT_CRIT),
    title,
    ariaLabel,
  };
}
