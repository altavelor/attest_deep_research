import { markdownBlockLines } from "@core/research/markdownBlockLines";
import {
  ARTIFACT_LIMITS,
  isBoundedString,
  isOptionalBoundedString,
  isOptionalCalculation,
  isOptionalCitationIds,
  isRecord,
} from "./artifactGuards";
import { isBlockArtifact } from "./blockArtifact";
import type {
  CalculationNote,
  MetricsArtifact,
  TableArtifact,
  TimelineArtifact,
} from "./blockTypes";
import {
  ATTACHMENT_SOURCE_URL,
  isChatImageId,
  isImageCrop,
  type ImageCrop,
} from "./imageCropRules";
import { isPublicHttpsUrl, isSafeVaultImagePath, validateImageUrl } from "./imagePolicy";

export { ARTIFACT_LIMITS };
export {
  ATTACHMENT_SOURCE_URL,
  isChatImageId,
  isImageCrop,
  MAX_CHAT_IMAGE_ID_CHARS,
  MIN_CROP_SIDE,
} from "./imageCropRules";
export type { ImageCrop };

export const CHART_TYPES = ["bar", "line", "scatter", "pie"] as const;
export const REPORT_CHART_ID_PREFIX = "report-chart-";

const ARTIFACT_MARKER_LINE = /^%%attest-artifact (report-chart-[1-9][0-9]?)%%\s*$/u;
export const LEADING_BLANK_LINES = /^(?:[ \t]*(?:\r\n|[\r\n]))+/u;

export type ChartType = (typeof CHART_TYPES)[number];

export interface AnswerImageVaultSource {
  contentHash?: string;
  documentPath: string;

  locator: string;
}

export interface AnswerImage {
  id: string;
  thumbnailUrl?: string;
  fullUrl?: string;
  vaultSource?: AnswerImageVaultSource;
  /** Id of a picture the chat stored, which stands in for a location a saved chat could not reach. */
  chatImage?: string;
  alt: string;
  caption?: string;
  crop?: ImageCrop;
  sourceUrl: string;
  sourceLabel: string;

  licenceName?: string;
  licenceUrl?: string;

  licensed?: boolean;
}

export interface ChartPoint {
  x: string | number;
  y: number;
}

export interface ChartSeries {
  name: string;
  points: ChartPoint[];
}

export interface ImageGalleryArtifact {
  type: "image-gallery";
  id: string;
  title?: string;
  images: AnswerImage[];
}

export interface ChartArtifact {
  type: "chart";
  id: string;
  title: string;
  subtitle?: string;
  chartType: ChartType;
  variant?: "dumbbell";
  highlight?: string;
  xLabel?: string;
  yLabel?: string;
  series: ChartSeries[];
  caption?: string;
  citationIds?: string[];
  calculation?: CalculationNote;
}

export type AnswerArtifact =
  ImageGalleryArtifact | ChartArtifact | MetricsArtifact | TimelineArtifact | TableArtifact;

/**
 * Every URL an artifact carries is re-validated here, because a saved chat is
 * untrusted input: hotlinks must stay public HTTPS image URLs, and a source or
 * licence link must be either a public HTTPS page or a contained vault path.
 */
export function isAnswerImage(value: unknown): value is AnswerImage {
  if (!isRecord(value)) return false;
  const hasVaultSource = value.vaultSource !== undefined;
  const hasLocation =
    isOptionalImageUrl(value.thumbnailUrl) &&
    isOptionalImageUrl(value.fullUrl) &&
    (!hasVaultSource || isVaultSource(value.vaultSource));
  return (
    isBoundedString(value.id, ARTIFACT_LIMITS.labelLength) &&
    typeof value.alt === "string" &&
    value.alt.length <= ARTIFACT_LIMITS.altLength &&
    isOptionalBoundedString(value.caption, ARTIFACT_LIMITS.captionLength) &&
    (value.crop === undefined || isImageCrop(value.crop)) &&
    (value.chatImage === undefined || isChatImageId(value.chatImage)) &&
    isBoundedString(value.sourceUrl, ARTIFACT_LIMITS.urlLength) &&
    (isSafeSourceUrl(value.sourceUrl, hasVaultSource) ||
      (value.sourceUrl === ATTACHMENT_SOURCE_URL && value.chatImage !== undefined)) &&
    isBoundedString(value.sourceLabel, ARTIFACT_LIMITS.titleLength) &&
    isOptionalBoundedString(value.licenceName, ARTIFACT_LIMITS.labelLength) &&
    (value.licenceUrl === undefined || isPublicHttpsUrl(value.licenceUrl)) &&
    (value.licensed === undefined || typeof value.licensed === "boolean") &&
    hasLocation
  );
}

function isOptionalImageUrl(value: unknown): boolean {
  if (value === undefined) return true;
  return isBoundedString(value, ARTIFACT_LIMITS.urlLength) && validateImageUrl(value).ok;
}

/** A vault-backed image may point at its document; anything else must be HTTPS. */
function isSafeSourceUrl(value: unknown, hasVaultSource: boolean): boolean {
  if (typeof value !== "string") return false;
  if (isPublicHttpsUrl(value)) return true;
  return hasVaultSource && isSafeVaultImagePath(value);
}

function isVaultSource(value: unknown): value is AnswerImageVaultSource {
  return (
    isRecord(value) &&
    isBoundedString(value.documentPath, 1024) &&
    isBoundedString(value.locator, 512) &&
    isOptionalBoundedString(value.contentHash, 128)
  );
}

function isChartPoint(value: unknown): value is ChartPoint {
  if (!isRecord(value)) return false;
  const xOk =
    (typeof value.x === "string" && value.x.length <= ARTIFACT_LIMITS.labelLength) ||
    (typeof value.x === "number" && Number.isFinite(value.x));
  return xOk && typeof value.y === "number" && Number.isFinite(value.y);
}

function isChartSeries(value: unknown): value is ChartSeries {
  return (
    isRecord(value) &&
    isBoundedString(value.name, ARTIFACT_LIMITS.labelLength) &&
    Array.isArray(value.points) &&
    value.points.length > 0 &&
    value.points.length <= ARTIFACT_LIMITS.chartPointsPerSeries &&
    value.points.every(isChartPoint) &&
    hasUniqueCategories(value.points)
  );
}

/**
 * A series may plot each category once. Repeated labels would render as extra
 * marks the equivalent data table cannot express, so the chart is rejected
 * rather than exported with silently missing rows.
 */
export function hasUniqueCategories(points: readonly ChartPoint[]): boolean {
  const seen = new Set<string>();
  for (const point of points) {
    const key = String(point.x);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export function isAnswerArtifact(value: unknown): value is AnswerArtifact {
  if (!isRecord(value)) return false;
  if (value.type === "image-gallery") {
    return (
      isBoundedString(value.id, ARTIFACT_LIMITS.labelLength) &&
      isOptionalBoundedString(value.title, ARTIFACT_LIMITS.titleLength) &&
      Array.isArray(value.images) &&
      value.images.length > 0 &&
      value.images.length <= ARTIFACT_LIMITS.galleryImages &&
      value.images.every(isAnswerImage)
    );
  }
  if (value.type === "chart") {
    return (
      isBoundedString(value.id, ARTIFACT_LIMITS.labelLength) &&
      isBoundedString(value.title, ARTIFACT_LIMITS.titleLength) &&
      typeof value.chartType === "string" &&
      (CHART_TYPES as readonly string[]).includes(value.chartType) &&
      isOptionalBoundedString(value.subtitle, ARTIFACT_LIMITS.subtitleLength) &&
      (value.variant === undefined || value.variant === "dumbbell") &&
      isOptionalBoundedString(value.highlight, ARTIFACT_LIMITS.labelLength) &&
      isOptionalBoundedString(value.xLabel, ARTIFACT_LIMITS.labelLength) &&
      isOptionalBoundedString(value.yLabel, ARTIFACT_LIMITS.labelLength) &&
      isOptionalBoundedString(value.caption, ARTIFACT_LIMITS.captionLength) &&
      isOptionalCitationIds(value.citationIds) &&
      isOptionalCalculation(value.calculation) &&
      Array.isArray(value.series) &&
      value.series.length > 0 &&
      value.series.length <= ARTIFACT_LIMITS.chartSeries &&
      value.series.every(isChartSeries) &&
      (value.chartType !== "pie" || isDrawablePie(value.series))
    );
  }
  return isBlockArtifact(value);
}

/**
 * A pie is drawable only as a single series of non-negative slices with a
 * positive total; anything else divides by zero or silently drops data.
 */
export function isDrawablePie(series: readonly ChartSeries[]): boolean {
  if (series.length !== 1) return false;
  const points = series[0].points;
  if (points.some((point) => point.y < 0)) return false;
  return points.reduce((total, point) => total + point.y, 0) > 0;
}

/** A dumbbell compares exactly two bar series that cover the same categories. */
export function isDumbbellShaped(chartType: ChartType, series: readonly ChartSeries[]): boolean {
  if (chartType !== "bar" || series.length !== 2) return false;
  const [from, to] = series.map((entry) => new Set(entry.points.map((point) => String(point.x))));
  return from.size === to.size && [...from].every((label) => to.has(label));
}

/**
 * Keeps only artifacts that satisfy the DTO contract. Used when loading saved
 * chats and when accepting artifacts produced during a run, so malformed or
 * legacy data degrades to a text-only answer instead of failing the render.
 */
export function sanitizeAnswerArtifacts(value: unknown): AnswerArtifact[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const artifacts = value.filter(isAnswerArtifact);
  return artifacts.length > 0 ? artifacts : undefined;
}

/** Builds the line that marks where the report writer placed an artifact. */
export function artifactMarker(id: string): string {
  return `%%attest-artifact ${id}%%`;
}

/** Returns the report chart id a single Markdown line marks, ignoring trailing whitespace. */
export function artifactMarkerId(line: string): string | undefined {
  return ARTIFACT_MARKER_LINE.exec(line)?.[1];
}

/**
 * Splits Markdown at top-level marker lines outside code, dropping each marker line with its line
 * ending. There is always one more segment than there are ids.
 */
export function splitArtifactMarkers(markdown: string): { segments: string[]; ids: string[] } {
  const segments: string[] = [];
  const ids: string[] = [];
  let copied = 0;
  for (const line of markdownBlockLines(markdown)) {
    if (line.container !== 0 || line.kind === "fenced") continue;
    const id = artifactMarkerId(line.content);
    if (id === undefined) continue;
    segments.push(markdown.slice(copied, line.start));
    ids.push(id);
    copied = line.end;
  }
  segments.push(markdown.slice(copied));
  return { segments, ids };
}

/** Removes every marker line together with the blank lines that follow it. */
export function removeArtifactMarkers(markdown: string): string {
  const { segments } = splitArtifactMarkers(markdown);
  return segments
    .map((segment, index) => (index === 0 ? segment : segment.replace(LEADING_BLANK_LINES, "")))
    .join("");
}
