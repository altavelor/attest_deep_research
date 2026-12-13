import type { TimelineArtifact, TimelineItem } from "@core/media";
import type { ArtifactRenderOptions } from "./renderOptions";

const MAX_STRIP_ITEMS = 4;
const MONTH_PRECISION = "YYYY-MM".length;

/**
 * Draws a timeline, marking each event as past, next or future relative to the answer date.
 * A few events of one calendar quarter are laid out as a horizontal strip.
 */
export function renderTimeline(
  containerEl: HTMLElement,
  { items }: TimelineArtifact,
  { answerDate, locale, t }: ArtifactRenderOptions,
): void {
  const list = containerEl.createEl("ol", { cls: "attest-block__timeline" });
  list.toggleClass("is-strip", fitsStrip(items));
  const day = localDay(answerDate);
  const isPast = (item: TimelineItem) => item.at < day.slice(0, item.at.length);
  const next = day ? earliest(items.filter((item) => !isPast(item))) : undefined;
  for (const item of items) {
    const state = item === next ? "next" : isPast(item) ? "past" : "future";
    const event = list.createEl("li", { cls: "attest-block__event" });
    if (day) event.addClass(`is-${state}`);
    event.createDiv({ cls: "attest-block__date", text: formatDate(item.at, locale) });
    const body = event.createDiv({ cls: "attest-block__event-body" });
    const title = body.createDiv({ cls: "attest-block__event-title", text: item.title });
    if (state === "next") {
      title.appendText(" ");
      title.createSpan({ cls: "attest-block__badge", text: t("chat.artifact.block.next") });
    }
    if (item.detail) body.createDiv({ cls: "attest-block__note", text: item.detail });
  }
}

/** The event whose period ends first; of two ending together, the one listed first. */
function earliest(items: readonly TimelineItem[]): TimelineItem | undefined {
  const periodEnd = ({ at }: TimelineItem) => `${at}-99-99`.slice(0, "YYYY-MM-DD".length);
  return [...items].sort((a, b) => periodEnd(a).localeCompare(periodEnd(b)))[0];
}

function fitsStrip(items: readonly TimelineItem[]): boolean {
  if (items.length > MAX_STRIP_ITEMS) return false;
  if (items.some((item) => item.at.length < MONTH_PRECISION)) return false;
  const quarters = items.map(
    ({ at }) => `${at.slice(0, 4)}/${Math.ceil(Number(at.slice(5, 7)) / 3)}`,
  );
  return new Set(quarters).size === 1;
}

/** The calendar day of a timestamp as `YYYY-MM-DD`, or an empty string for an unreadable one. */
function localDay(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Writes a year, month or day in the locale's short form; a day no month has stays as written. */
function formatDate(at: string, locale: string): string {
  const [year, month, day] = at.split("-").map(Number);
  if (month === undefined) return at;
  const date = new Date(0);
  date.setUTCFullYear(year!, month - 1, day ?? 1);
  if (date.getUTCMonth() !== month - 1) return at;
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    ...(day === undefined ? { month: "short" } : { month: "numeric", day: "numeric" }),
  }).format(date);
}
