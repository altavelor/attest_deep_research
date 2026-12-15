import { formatChartNumber, isScientific } from "./chartGeometry";

const UNSPACED_UNIT = /^[%‰°]/u;

/** Writes a block figure for the locale, padded to `decimals` when the figure carries them. */
export function formatBlockNumber(value: number, locale: string, decimals?: number): string {
  if (decimals === undefined || isScientific(value)) return formatChartNumber(value, locale);
  const digits = { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  return new Intl.NumberFormat(locale, digits).format(value + 0);
}

export function withUnit(figure: string, unit: string | undefined): string {
  if (!unit) return figure;
  return UNSPACED_UNIT.test(unit) ? `${figure}${unit}` : `${figure}\u00a0${unit}`;
}

/** Draws a bar whose length is a share of its track; a share of zero leaves the track empty. */
export function renderMagnitudeBar(containerEl: HTMLElement, share: number): void {
  const track = containerEl.createDiv({
    cls: "attest-block__track",
    attr: { "aria-hidden": true },
  });
  if (share <= 0) return;
  track
    .createDiv({ cls: "attest-block__bar" })
    .style.setProperty("--attest-block-share", `${share * 100}%`);
}
