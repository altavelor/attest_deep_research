export const RING_PERIOD_MS = 1250;
export const WAVE_PERIOD_MS = 1300;
export const CARD_PERIOD_MS = 1000;

export function phaseDelay(periodMs: number, now = performance.now(), offsetMs = 0): string {
  const phase = (((now - offsetMs) % periodMs) + periodMs) % periodMs;
  return `-${Math.round(phase)}ms`;
}

export function wavePhaseDelays(length: number, now = performance.now()): string[] {
  const staggerMs = Math.min(110, 950 / length);
  return Array.from({ length }, (_, index) => phaseDelay(WAVE_PERIOD_MS, now, index * staggerMs));
}

/**
 * Creates a label whose letters pulse in a travelling wave. A language that joins
 * letters (Arabic) gets a plain label because per-letter spans break its shaping.
 */
export function createWaveLabel(
  parent: HTMLElement,
  text: string,
  cls?: string,
  locale?: string,
): HTMLElement {
  if (locale?.startsWith("ar")) {
    return parent.createSpan({ ...(cls ? { cls } : {}), text, attr: { dir: "auto" } });
  }
  const label = parent.createSpan({
    cls: cls ? `attest-chat__wave ${cls}` : "attest-chat__wave",
    attr: { "aria-label": text, role: "img", dir: "auto" },
  });
  const characters = Array.from(text);
  const delays = wavePhaseDelays(characters.length);
  characters.forEach((character, index) => {
    const letter = label.createSpan({
      text: character === " " ? "\u00a0" : character,
      attr: { "aria-hidden": "true" },
    });
    letter.style.animationDelay = delays[index]!;
  });
  return label;
}
