import type { Translate } from "@adapters/i18n";
import type { RunMetrics } from "@application/contracts/research";
import type { ChatSessionState } from "@application/use-cases/chat";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import {
  CONTEXT_CRIT,
  CONTEXT_WARN,
  contextFillPercent,
  metricLevel,
  streamedChars,
} from "@core/chat/runMetricsMath";
import { chainRunSignals, runStateOf, type RunDetail, type RunState } from "@core/chat/runStatus";
import { contextWindowStatus } from "./chatViewStatus";
import type { ContextWindowUsage } from "./contextWindowUsage";
import { researchStepText } from "./deep-research/researchActivityText";
import { RunMetricsView } from "./RunMetricsView";
import type { RunStatusLine, RunStatusView } from "./RunStatusLine";
import { formatStepDuration } from "./workflow/index";

interface RunStatusControllerOptions {
  session: () => ChatSessionState;
  t: Translate;
  locale: () => string;
  getContextWindowUsage: () => ContextWindowUsage | null;
  getLine: () => RunStatusLine | undefined;
  registerInterval: (id: number) => number;
  now?: () => number;
}

const CONTEXT_REFRESH_MS = 900;

export class RunStatusController {
  private readonly now: () => number;
  private contextCache: { view: RunStatusView["context"]; at: number } | null = null;
  private lastActivityAt: number;
  private sawRun = false;
  private interval: number | null = null;
  private metricsView: RunMetricsView | null = null;
  private metricsHost: HTMLElement | null = null;
  private metricsRevision = 0;
  private lastRunMetrics: RunMetrics | null = null;

  constructor(private readonly options: RunStatusControllerOptions) {
    this.now = options.now ?? (() => performance.now());
    this.lastActivityAt = this.now();
  }

  noteActivity(): void {
    this.lastActivityAt = this.now();
  }

  refresh(options: { forceContext?: boolean } = {}): void {
    const { getLine, session, t, locale, registerInterval } = this.options;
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
    line.setAsked(running || current.messages.some((message) => message.role === "user"));

    const assistant = current.messages.at(-1);
    const lastAssistant = assistant?.role === "assistant" ? assistant : undefined;
    const progress = lastAssistant?.researchProgress;
    const activityText = current.researchActivity
      ? researchStepText(current.researchActivity.step, t)
      : undefined;
    const elapsedMs = progress?.reasoning.durationMs;
    const state = runStateOf({
      status: this.sawRun ? current.status : "idle",
      ...chainRunSignals(progress),
      hasAnswerText: lastAssistant !== undefined && lastAssistant.content.length > 0,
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
      context: this.contextView(running, options.forceContext === true),
    });
    if (current.runMetrics !== this.lastRunMetrics) {
      this.lastRunMetrics = current.runMetrics;
      this.metricsRevision += 1;
    }
    this.metricsViewFor(line.metricsEl).update({
      running,
      metrics: current.runMetrics,
      round: lastAssistant?.isFallback ? null : current.round,
      finalUsage: lastAssistant?.usage,
      metricsRevision: this.metricsRevision,
    });
  }

  resetForChat(): void {
    this.clearInterval();
    this.sawRun = false;
    this.contextCache = null;
    this.metricsView?.reset();
    this.noteActivity();
    this.options.getLine()?.setNotice(null);
  }

  private contextView(running: boolean, force: boolean): RunStatusView["context"] {
    const { session, getContextWindowUsage, t } = this.options;
    const now = this.now();
    const cache = this.contextCache;
    if (running && !force && cache && now - cache.at < CONTEXT_REFRESH_MS) return cache.view;
    const view = contextMetric(getContextWindowUsage(), running ? session().round : null, t);
    this.contextCache = running ? { view, at: now } : null;
    return view;
  }

  dispose(): void {
    this.clearInterval();
    this.metricsView?.dispose();
    this.metricsView = null;
    this.metricsHost = null;
  }

  private metricsViewFor(host: HTMLElement): RunMetricsView {
    if (this.metricsView) {
      if (this.metricsHost !== host) {
        this.metricsView.rehost(host);
        this.metricsHost = host;
      }
      return this.metricsView;
    }
    const { session, t, locale } = this.options;
    this.metricsHost = host;
    this.metricsView = new RunMetricsView(host, {
      locale,
      t,
      getChars: () => streamedChars(session().messages.at(-1)),
    });
    return this.metricsView;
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
  return { label: t(`chat.status.state.${heading}`), detail: detailText(detail, t, locale) };
}

function detailText(detail: RunDetail | null, t: Translate, locale: string): string {
  if (detail === null || detail.kind === "text") return "";
  if (detail.kind === "elapsed") return formatStepDuration(detail.ms, locale);
  const count = new Intl.NumberFormat(locale).format(detail.count);
  return t(`chat.status.detail.${detail.kind}`, { count });
}

function contextMetric(
  usage: ContextWindowUsage | null,
  round: ChatSessionState["round"],
  t: Translate,
): RunStatusView["context"] {
  if (!usage || !Number.isFinite(usage.limitTokens) || usage.limitTokens <= 0) return null;
  const { limitTokens } = usage;
  const roundTokens = round ? round.lastInputTokens + round.lastOutputTokens : 0;
  const fromRound = roundTokens > 0;
  const tokens = fromRound ? roundTokens : usage.estimatedTokens;
  if (!Number.isFinite(tokens)) return null;
  const { title, ariaLabel, usedPercent } = contextWindowStatus(tokens, limitTokens, t);
  const percent = fromRound ? contextFillPercent(round, limitTokens) : usedPercent;
  if (percent === null || !Number.isFinite(percent)) return null;
  return {
    percent,
    level: metricLevel(percent / 100, CONTEXT_WARN, CONTEXT_CRIT),
    title,
    ariaLabel,
  };
}
