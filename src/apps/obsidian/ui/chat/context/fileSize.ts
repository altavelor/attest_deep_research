import type { Translate } from "@adapters/i18n";

const KILOBYTE = 1024;
const MEGABYTE = 1024 * 1024;

/** A file size in whole kilobytes, or in megabytes with one decimal from one megabyte up. */
export function formatFileSize(bytes: number, t: Translate): string {
  return bytes < MEGABYTE
    ? t("chat.files.sizeKilobytes", { size: Math.ceil(bytes / KILOBYTE) })
    : t("chat.files.sizeMegabytes", { size: Math.round((bytes / MEGABYTE) * 10) / 10 });
}
