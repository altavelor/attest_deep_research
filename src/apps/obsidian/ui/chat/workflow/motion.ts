import type { Entrance } from "./nodeMotion";

export const RING_PERIOD_MS = 1250;
export const WAVE_PERIOD_MS = 1300;
export const CARD_PERIOD_MS = 1000;

export function phaseDelay(periodMs: number, now = performance.now(), offsetMs = 0): string {
  const phase = (((now - offsetMs) % periodMs) + periodMs) % periodMs;
  return `-${Math.round(phase)}ms`;
}

export const WAVE_ENTER_DELAY_MS = 100;

export function waveStaggerMs(length: number): number {
  return Math.min(110, 950 / length);
}

export function waveRevealStaggerMs(length: number): number {
  return Math.min(25, 300 / length);
}

export function wavePhaseDelays(length: number, now = performance.now()): string[] {
  const staggerMs = waveStaggerMs(length);
  return Array.from({ length }, (_, index) => phaseDelay(WAVE_PERIOD_MS, now, index * staggerMs));
}

/**
 * Creates a label whose letters pulse in a travelling wave. An entering label also shows its
 * letters one by one at a short stagger, resuming from the entrance's elapsed time. A
 * language that joins letters (Arabic) gets a plain label because per-letter spans break its shaping.
 */
export function createWaveLabel(
  parent: HTMLElement,
  text: string,
  cls?: string,
  locale?: string,
  entrance?: Entrance | null,
): HTMLElement {
  if (locale?.startsWith("ar")) {
    return parent.createSpan({ ...(cls ? { cls } : {}), text, attr: { dir: "auto" } });
  }
  const label = parent.createSpan({
    cls: [
      cls ? `attest-chat__wave ${cls}` : "attest-chat__wave",
      entrance && "attest-chat__wave--enter",
    ]
      .filter(Boolean)
      .join(" "),
    attr: { "aria-label": text, role: "img", dir: "auto" },
  });
  const characters = Array.from(text);
  const delays = wavePhaseDelays(characters.length);
  const revealMs = waveRevealStaggerMs(characters.length);
  characters.forEach((character, index) => {
    const letter = label.createSpan({
      text: character === " " ? "\u00a0" : character,
      attr: { "aria-hidden": "true" },
    });
    letter.style.animationDelay = entrance
      ? `${Math.round(WAVE_ENTER_DELAY_MS + index * revealMs - entrance.elapsedMs)}ms, ${delays[index]}`
      : delays[index];
  });
  return label;
}
