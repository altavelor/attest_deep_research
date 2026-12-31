import type { Translate } from "@adapters/i18n";
import type { RunMetrics } from "@application/contracts/research";
import {
  averageTokensPerSecond,
  cacheHitPercent,
  liveOutputTokens,
  type MetricLevel,
  metricLevel,
  type RateSample,
  STEPS_CRIT,
  STEPS_WARN,
} from "@core/chat/runMetricsMath";
import type { RunRound } from "@core/chat/runRound";
import { estimateTextTokensFromLength } from "@core/research/prompts";
import { createMetricCounter, type MetricCounter } from "./metricCounter";
import { METRIC_ICON_SHAPES, type MetricKey } from "./runMetricIcons";
import { createSvgIcon } from "./workflow/index";

export interface RunMetricsInput {
  running: boolean;
  metrics: RunMetrics | null;
  steps: Pick<RunRound, "round" | "limit"> | null;
  finalUsage: { inputTokens: number; outputTokens: number } | undefined;
}

export interface RunMetricsViewOptions {
  locale: () => string;
  t: Translate;
  getChars: () => number;
}

interface MetricItem {
  el: HTMLElement;
  text: Text;
}

const METRIC_ORDER: readonly MetricKey[] = ["in", "out", "speed", "steps", "cache"];
const SPEED_EASE_MS = 700;
const SAMPLE_INTERVAL_MS = 100;
const SAMPLE_KEEP_MS = 5000;
const RATE_SETTLE_MS = 2500;
const FIRST_FRAME_MS = 16;
const COMPACT_ABOVE = 999_999;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Renders the run totals, live generation speed and step budget in the status line.
 * Numbers ease toward their targets in one animation frame loop while output streams
 * or a counter moves. The first update after opening or switching chats writes them at once.
 */
export class RunMetricsView {
  private readonly items: Record<MetricKey, MetricItem>;
  private readonly inCounter: MetricCounter;
  private readonly outCounter: MetricCounter;
  private readonly speedCounter: MetricCounter;
  private readonly samples = new Map<string, RateSample[]>();
  private lastRate = 0;
  private activeUntil = 0;
  private readonly instant: boolean;
  private reportedOut = 0;
  private streamedTokens = 0;
  private sessionChars: Readonly<Record<string, number>> = { main: 0 };
  private baselineChars = 0;
  private shownOut = 0;
  private running = false;
  private snapNext = true;
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private frame: number | null = null;
  private lastFrameAt: number | null = null;
  private disposed = false;

  constructor(
    private host: HTMLElement,
    private readonly options: RunMetricsViewOptions,
  ) {
    this.instant =
      typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MOTION_QUERY).matches;
    this.items = Object.fromEntries(
      METRIC_ORDER.map((key) => [key, this.createItem(key)]),
    ) as Record<MetricKey, MetricItem>;
    const format = (value: number) => this.formatCount(value);
    this.inCounter = createMetricCounter(this.items.in.text, format, { instant: this.instant });
    this.outCounter = createMetricCounter(this.items.out.text, format, { instant: this.instant });
    this.speedCounter = createMetricCounter(
      this.items.speed.text,
      (value) =>
        this.options.t("chat.status.metric.speedValue", { value: this.formatCount(value) }),
      { instant: this.instant, easeMs: SPEED_EASE_MS },
    );
  }

  update(input: RunMetricsInput): void {
    if (this.disposed) return;
    const { running, metrics, steps, finalUsage } = input;
    const chars = this.options.getChars();
    if (running && !this.running) this.startRun(chars);
    const reportedOut = metrics?.outputTokens ?? 0;
    if (reportedOut !== this.reportedOut) {
      this.reportedOut = reportedOut;
      this.baselineChars = chars;
    }
    this.running = running;

    this.setCounter(this.inCounter, metrics?.inputTokens ?? finalUsage?.inputTokens ?? 0);

    const outTarget = running
      ? this.liveOutputTarget(metrics, chars)
      : finalUsage === undefined
        ? Math.max(metrics?.outputTokens ?? 0, this.shownOut)
        : (metrics?.outputTokens ?? finalUsage.outputTokens);
    this.setCounter(this.outCounter, outTarget);
    this.snapNext = false;

    this.renderSteps(steps);
    this.renderCache(metrics);
    const now = performance.now();
    const streamedTokens = estimateTextTokensFromLength(metrics?.streamedOutputChars ?? 0);
    if (running && streamedTokens > this.streamedTokens) this.activeUntil = now + RATE_SETTLE_MS;
    this.streamedTokens = streamedTokens;
    this.sessionChars = metrics?.streamedOutputCharsBySession ?? {
      main: metrics?.streamedOutputChars ?? 0,
    };
    this.recordSample(now);
    this.renderSpeed(now);
    if (this.animating(now)) this.schedule();
    else this.cancelFrame();
  }

  rehost(host: HTMLElement): void {
    if (this.disposed || host === this.host) return;
    this.host = host;
    for (const key of METRIC_ORDER) host.appendChild(this.items[key].el);
  }

  reset(): void {
    this.cancelFrame();
    this.running = false;
    this.snapNext = true;
    this.startRun(0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFrame();
    this.inCounter.dispose();
    this.outCounter.dispose();
    this.speedCounter.dispose();
    for (const key of METRIC_ORDER) this.items[key].el.remove();
  }

  private createItem(key: MetricKey): MetricItem {
    const el = this.host.createSpan({
      cls: "attest-chat__metric",
      attr: { "data-metric": key, title: this.options.t(`chat.status.metric.${key}`) },
    });
    el.hidden = key !== "in" && key !== "out";
    createSvgIcon(el, METRIC_ICON_SHAPES[key], "attest-chat__metric-icon");
    const valueEl = el.createSpan({ cls: "attest-chat__metric-value" });
    const text = valueEl.ownerDocument.createTextNode("");
    valueEl.appendChild(text);
    return { el, text };
  }

  private setCounter(counter: MetricCounter, target: number): void {
    if (this.snapNext) counter.snap(target);
    else counter.setTarget(target);
  }

  private startRun(chars: number): void {
    this.shownOut = 0;
    this.streamedTokens = 0;
    this.sessionChars = { main: 0 };
    this.samples.clear();
    this.lastRate = 0;
    this.activeUntil = 0;
    this.lastSampleAt = Number.NEGATIVE_INFINITY;
    this.baselineChars = chars;
    this.inCounter.snap(0);
    this.outCounter.snap(0);
    this.speedCounter.snap(0);
  }

  private liveOutputTarget(metrics: RunMetrics | null, chars: number): number {
    const live = liveOutputTokens({
      exact: metrics?.outputTokens ?? 0,
      chars,
      baselineChars: this.baselineChars,
    });
    this.shownOut = Math.max(this.shownOut, live);
    return this.shownOut;
  }

  private renderSteps(round: RunMetricsInput["steps"]): void {
    const visible = round !== null && round.limit > 0;
    this.setVisible("steps", visible);
    if (!visible || !round) return;
    const level = metricLevel(round.round / round.limit, STEPS_WARN, STEPS_CRIT);
    this.setLevel("steps", level);
    this.setText(
      "steps",
      this.options.t("chat.status.metric.stepsValue", {
        used: this.formatCount(round.round),
        limit: this.formatCount(round.limit),
      }),
    );
  }

  private renderCache(metrics: RunMetrics | null): void {
    this.setVisible("cache", metrics !== null);
    if (metrics === null) return;
    this.setText(
      "cache",
      new Intl.NumberFormat(this.locale(), { style: "percent" }).format(
        (cacheHitPercent(metrics) ?? 0) / 100,
      ),
    );
  }

  private recordSample(now: number): void {
    if (!this.running || now - this.lastSampleAt < SAMPLE_INTERVAL_MS) return;
    for (const [session, chars] of Object.entries(this.sessionChars)) {
      let history = this.samples.get(session);
      if (!history) {
        history = [];
        if (Number.isFinite(this.lastSampleAt)) {
          history.push({ at: Math.max(this.lastSampleAt, now - SAMPLE_INTERVAL_MS), tokens: 0 });
        }
        this.samples.set(session, history);
      }
      history.push({ at: now, tokens: estimateTextTokensFromLength(chars) });
      while (history[0] && now - history[0].at > SAMPLE_KEEP_MS) history.shift();
    }
    this.lastSampleAt = now;
  }

  private renderSpeed(now: number): void {
    this.setVisible("speed", this.running);
    this.lastRate =
      this.running && now < this.activeUntil
        ? (averageTokensPerSecond(this.samples.values(), now) ?? this.lastRate)
        : 0;
    this.setCounter(this.speedCounter, this.lastRate);
  }

  private animating(now: number): boolean {
    return this.moving() || (this.running && now < this.activeUntil);
  }

  private moving(): boolean {
    return !this.inCounter.settled() || !this.outCounter.settled() || !this.speedCounter.settled();
  }

  private schedule(): void {
    if (this.frame === null && !this.disposed) {
      this.frame = window.requestAnimationFrame(this.tick);
    }
  }

  private cancelFrame(): void {
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.frame = null;
    this.lastFrameAt = null;
  }

  private readonly tick = (): void => {
    this.frame = null;
    if (this.disposed) return;
    const now = performance.now();
    const dt = this.lastFrameAt === null ? FIRST_FRAME_MS : now - this.lastFrameAt;
    this.lastFrameAt = now;
    this.inCounter.step(dt);
    this.outCounter.step(dt);
    this.speedCounter.step(dt);
    this.recordSample(now);
    this.renderSpeed(now);
    if (this.animating(now)) this.schedule();
    else this.lastFrameAt = null;
  };

  private setText(key: MetricKey, text: string): void {
    const node = this.items[key].text;
    if (node.data !== text) node.data = text;
  }

  private setVisible(key: MetricKey, visible: boolean): void {
    this.items[key].el.hidden = !visible;
  }

  private setLevel(key: MetricKey, level: MetricLevel): void {
    const el = this.items[key].el;
    el.toggleClass("is-warn", level === "warn");
    el.toggleClass("is-crit", level === "crit");
  }

  private locale(): string | undefined {
    return this.options.locale() || undefined;
  }

  private formatCount(value: number): string {
    const options: Intl.NumberFormatOptions | undefined =
      value > COMPACT_ABOVE ? { notation: "compact", maximumFractionDigits: 1 } : undefined;
    return new Intl.NumberFormat(this.locale(), options).format(value);
  }
}
