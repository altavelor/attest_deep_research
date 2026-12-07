import { formatClock } from "../../report/format";

function isTime(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

/** Shows the UTC time of day of a saved time, or the saved text itself when it is not a time. */
export function clockOf(at: string): string {
  return isTime(at) ? formatClock(at) : at;
}

/** Shows the UTC date and time of a saved time, or the saved text itself when it is not a time. */
export function stampOf(at: string): string {
  return isTime(at)
    ? `${new Date(Date.parse(at)).toISOString().slice(0, 19).replace("T", " ")} UTC`
    : at;
}
