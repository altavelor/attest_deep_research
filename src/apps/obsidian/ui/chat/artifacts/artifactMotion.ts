import type { Entrance } from "../workflow/index";
import { formatBlockNumber, withUnit } from "./blockPrimitives";

export const ARTIFACT_ENTER_MS = 3200;

const WINDOW_ANIMATION = "attest-art-window";
const COUNT_START_MS = 250;
const COUNT_STEP_MS = 90;
const COUNT_MS = 900;
const MAX_PLACES = 4;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const INDEXED_PARTS = [
  ".attest-chart__bar",
  ".attest-chart__segment",
  ".attest-chart__marker",
  ".attest-chart__connector",
  ".attest-block__card",
  ".attest-block__event",
  ".attest-block__table tbody tr",
  ".attest-block__bar",
];

/** Numbers the repeated parts of a chart or block so the stylesheet can stagger their entrance. */
export function indexMotionParts(root: Element): void {
  for (const selector of INDEXED_PARTS) {
    root.querySelectorAll<HTMLElement | SVGElement>(selector).forEach((part, index) => {
      part.style.setProperty("--attest-i", String(index));
    });
  }
}

/**
 * Marks a freshly drawn artifact as entering. The stylesheet draws its parts in, the figure drops
 * the mark when its window animation ends, and metric figures count up from zero through a frame
 * loop that stops by itself once the figure leaves the page.
 */
export function enterArtifact(
  figure: HTMLElement,
  entrance: Entrance,
  order: number,
  locale: string,
): void {
  indexMotionParts(figure);
  figure.classList.add("attest-artifact--enter");
  figure.style.setProperty("--attest-art-i", String(order));
  figure.style.setProperty("--attest-enter-elapsed", `${Math.round(entrance.elapsedMs)}ms`);
  figure.addEventListener("animationend", (event) => {
    if (event.target === figure && event.animationName === WINDOW_ANIMATION) {
      figure.classList.remove("attest-artifact--enter");
    }
  });
  const view = figure.ownerDocument.defaultView;
  if (view?.matchMedia?.(REDUCED_MOTION_QUERY).matches) return;
  figure.querySelectorAll<HTMLElement>("[data-attest-count]").forEach((valueEl, index) => {
    countUp(
      valueEl,
      locale,
      order * 220 + COUNT_START_MS + index * COUNT_STEP_MS - entrance.elapsedMs,
    );
  });
}

function countUp(valueEl: HTMLElement, locale: string, delayMs: number): void {
  const view = valueEl.ownerDocument.defaultView;
  const target = Number(valueEl.dataset.attestCount);
  if (!view || !Number.isFinite(target)) return;
  const final = valueEl.textContent ?? "";
  const decimals =
    valueEl.dataset.attestDecimals === undefined
      ? undefined
      : Number(valueEl.dataset.attestDecimals);
  const unit = valueEl.dataset.attestUnit;
  const places = decimals ?? Math.min(MAX_PLACES, (String(target).split(".")[1] ?? "").length);
  const write = (value: number): void => {
    const rounded = Number(value.toFixed(places));
    valueEl.textContent = withUnit(formatBlockNumber(rounded, locale, decimals), unit);
  };
  const startedAt = view.performance.now() + delayMs;
  write(0);
  const step = (): void => {
    if (!valueEl.isConnected) return;
    const progress = Math.min(1, Math.max(0, (view.performance.now() - startedAt) / COUNT_MS));
    if (progress >= 1) {
      valueEl.textContent = final;
      return;
    }
    write(target * (1 - Math.pow(1 - progress, 3)));
    view.requestAnimationFrame(step);
  };
  view.requestAnimationFrame(step);
}
