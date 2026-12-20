import type { MetricDelta, MetricItem, MetricsArtifact } from "@core/media";
import { formatBlockNumber, renderMagnitudeBar, withUnit } from "./blockPrimitives";
import type { ArtifactRenderOptions } from "./renderOptions";

const MAX_COLUMNS = 4;
const MAGNITUDE_SPREAD = 20;

/** Draws the figures of a metrics block as a grid of cards. */
export function renderMetrics(
  containerEl: HTMLElement,
  { items }: MetricsArtifact,
  options: ArtifactRenderOptions,
): void {
  const columns = Math.min(items.length, MAX_COLUMNS);
  const grid = containerEl.createDiv({
    cls: columns === 1 ? "attest-block__metrics is-single" : "attest-block__metrics",
  });
  grid.style.setProperty("--attest-block-columns", String(columns));
  const largest = magnitudeScale(items);
  for (const item of items) {
    const card = grid.createDiv({ cls: "attest-block__card" });
    card.toggleClass("is-current", item.current === true);
    card.createDiv({ cls: "attest-block__label", text: item.label });
    const value = formatBlockNumber(item.value, options.locale, item.decimals);
    card.createDiv({
      cls: "attest-block__value",
      text: withUnit(value, item.unit),
      attr: {
        "data-attest-count": String(item.value),
        ...(item.decimals === undefined ? {} : { "data-attest-decimals": String(item.decimals) }),
        ...(item.unit === undefined ? {} : { "data-attest-unit": item.unit }),
      },
    });
    if (largest !== null) renderMagnitudeBar(card, item.value / largest);
    if (item.delta) renderDelta(card, item.delta, options.locale);
    if (item.note) card.createDiv({ cls: "attest-block__note", text: item.note });
  }
}

/** The value magnitude bars are measured against, or null when the cards need no bars. */
function magnitudeScale(items: readonly MetricItem[]): number | null {
  const values = items.map((item) => item.value);
  const smallest = Math.min(...values);
  const largest = Math.max(...values);
  const comparable = smallest >= 0 && items.every((item) => item.unit === items[0].unit);
  return comparable && largest > smallest * MAGNITUDE_SPREAD ? largest : null;
}

function renderDelta(card: HTMLElement, delta: MetricDelta, locale: string): void {
  const arrow = delta.value > 0 ? "▲" : delta.value < 0 ? "▼" : "";
  const amount = withUnit(formatBlockNumber(Math.abs(delta.value), locale), delta.unit);
  const change = arrow ? `${arrow} ${amount}` : delta.text ? "" : amount;
  card.createDiv({
    cls: `attest-block__delta is-${delta.tone}`,
    text: [change, delta.text].filter(Boolean).join(" "),
  });
}
