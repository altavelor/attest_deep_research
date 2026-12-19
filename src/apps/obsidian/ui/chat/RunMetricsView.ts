import type { Translate } from "@adapters/i18n";
import type { RunMetrics } from "@application/contracts/research";
import {
  cacheHitPercent,
  liveOutputTokens,
  type MetricLevel,
  metricLevel,
  type RateSample,
  STEPS_CRIT,
  STEPS_WARN,
  tokensPerSecond,
} from "@core/chat/runMetricsMath";
import type { RunRound } from "@core/chat/runRound";
import { createMetricCounter, type MetricCounter } from "./metricCounter";
import { METRIC_ICON_SHAPES, type MetricKey } from "./runMetricIcons";
import { createSvgIcon } from "./workflow/index";

export interface RunMetricsInput {
  running: boolean;
  metrics: RunMetrics | null;
  round: RunRound | null;
  finalUsage: { inputTokens: number; outputTokens: number } | undefined;
  metricsRevision: number;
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
const SAMPLE_INTERVAL_MS = 100;
const SAMPLE_KEEP_MS = 5000;
const FIRST_FRAME_MS = 16;
const COMPACT_ABOVE = 999_999;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Renders the five icon metrics after the context item of the run status line:
 * input, output, speed, steps and cache. Numbers ease toward their targets in
 * one animation frame loop that runs only while a run is active or a counter moves.
 */
export class RunMetricsView {
  private readonly items: Record<MetricKey, MetricItem>;
  private readonly inCounter: MetricCounter;
  private readonly outCounter: MetricCounter;
  private readonly samples: RateSample[] = [];
  private readonly instant: boolean;
  private revision = Number.NaN;
  private baselineChars = 0;
  private shownOut = 0;
  private running = false;
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private frame: number | null = null;
  private lastFrameAt: number | null = null;
  private speedText = "";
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
  }

  update(input: RunMetricsInput): void {
    if (this.disposed) return;
    const { running, metrics, round, finalUsage, metricsRevision } = input;
    const chars = this.options.getChars();
    if (running && !this.running) this.startRun(chars);
    if (metricsRevision !== this.revision) {
      this.revision = metricsRevision;
      this.baselineChars = chars;
    }
    this.running = running;

    const inTarget = metrics?.inputTokens ?? finalUsage?.inputTokens;
    this.setVisible("in", inTarget !== undefined);
    if (inTarget !== undefined) this.inCounter.setTarget(inTarget);

    const hasTotals = metrics !== null || finalUsage !== undefined;
    const outTarget = running
      ? this.liveOutputTarget(metrics, chars)
      : finalUsage === undefined
        ? Math.max(metrics?.outputTokens ?? 0, this.shownOut)
        : (metrics?.outputTokens ?? finalUsage.outputTokens);
    this.setVisible("out", outTarget > 0 || hasTotals);
    this.outCounter.setTarget(outTarget);

    this.renderSteps(round);
    this.renderCache(metrics);
    const now = performance.now();
    this.recordSample(now);
    this.renderSpeed(now);
    if (this.running || this.moving()) this.schedule();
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
    this.revision = Number.NaN;
    this.startRun(0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFrame();
    this.inCounter.dispose();
    this.outCounter.dispose();
    for (const key of METRIC_ORDER) this.items[key].el.remove();
  }

  private createItem(key: MetricKey): MetricItem {
    const el = this.host.createSpan({
      cls: "attest-chat__metric",
      attr: { "data-metric": key, title: this.options.t(`chat.status.metric.${key}`) },
    });
    createSvgIcon(el, METRIC_ICON_SHAPES[key], "attest-chat__metric-icon");
    const valueEl = el.createSpan({ cls: "attest-chat__metric-value" });
    const text = valueEl.ownerDocument.createTextNode("");
    valueEl.appendChild(text);
    return { el, text };
  }

  private startRun(chars: number): void {
    this.shownOut = 0;
    this.samples.length = 0;
    this.lastSampleAt = Number.NEGATIVE_INFINITY;
    this.baselineChars = chars;
    this.inCounter.snap(0);
    this.outCounter.snap(0);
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

  private renderSteps(round: RunRound | null): void {
    const visible = round !== null && round.limit > 0;
    this.setVisible("steps", visible);
    if (!round || round.limit <= 0) return;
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
    const percent = cacheHitPercent(metrics);
    this.setVisible("cache", percent !== null);
    if (percent === null) return;
    this.setText(
      "cache",
      new Intl.NumberFormat(this.locale(), { style: "percent" }).format(percent / 100),
    );
  }

  private recordSample(now: number): void {
    if (!this.running || now - this.lastSampleAt < SAMPLE_INTERVAL_MS) return;
    this.lastSampleAt = now;
    this.samples.push({ at: now, tokens: this.shownOut });
    let oldest = this.samples[0];
    while (oldest && now - oldest.at > SAMPLE_KEEP_MS) {
      this.samples.shift();
      oldest = this.samples[0];
    }
  }

  private renderSpeed(now: number): void {
    const rate = this.running ? tokensPerSecond(this.samples, now) : null;
    const text =
      rate === null
        ? "—"
        : this.options.t("chat.status.metric.speedValue", { value: this.formatCount(rate) });
    if (text === this.speedText) return;
    this.speedText = text;
    this.items.speed.text.data = text;
  }

  private moving(): boolean {
    return !this.inCounter.settled() || !this.outCounter.settled();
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
    this.recordSample(now);
    this.renderSpeed(now);
    if (this.running || this.moving()) this.schedule();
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
