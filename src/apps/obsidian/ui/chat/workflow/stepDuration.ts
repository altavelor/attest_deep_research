export function formatStepDuration(ms: number, locale: string): string {
  const seconds = ms / 1000;
  if (seconds < 60) {
    return formatUnit(seconds, "second", locale, seconds < 10 ? 1 : 0);
  }
  const wholeSeconds = Math.round(seconds);
  return [
    formatUnit(Math.floor(wholeSeconds / 60), "minute", locale),
    formatUnit(wholeSeconds % 60, "second", locale),
  ].join(" ");
}

function formatUnit(
  value: number,
  unit: "second" | "minute",
  locale: string,
  fractionDigits = 0,
): string {
  const parts = new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: unit === "minute" ? "short" : "narrow",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).formatToParts(value);
  return parts
    .map((part, index) =>
      part.type === "unit" && parts[index - 1]?.type !== "literal" ? ` ${part.value}` : part.value,
    )
    .join("");
}
