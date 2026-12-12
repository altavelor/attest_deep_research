export const ARTIFACT_LIMITS = {
  galleryImages: 12,
  chartSeries: 4,
  chartPointsPerSeries: 50,
  metricItems: 6,
  timelineItems: 12,
  tableColumns: 6,
  tableRows: 30,
  calculationLines: 6,
  citationIds: 12,
  decimals: 4,
  titleLength: 200,
  subtitleLength: 200,
  captionLength: 500,
  altLength: 300,
  labelLength: 80,
  calculationLineLength: 200,
  urlLength: 2048,
} as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

export function isOptionalBoundedString(value: unknown, maxLength: number): boolean {
  return value === undefined || isBoundedString(value, maxLength);
}

export function isBoundedList(
  value: unknown,
  minimum: number,
  maximum: number,
  isEntry: (entry: unknown) => boolean,
): boolean {
  return (
    Array.isArray(value) &&
    value.length >= minimum &&
    value.length <= maximum &&
    Array.from(value).every(isEntry)
  );
}

/** Tells whether the citation ids of an artifact are absent or a bounded list of bounded ids. */
export function isOptionalCitationIds(value: unknown): boolean {
  return (
    value === undefined ||
    isBoundedList(value, 0, ARTIFACT_LIMITS.citationIds, (id) =>
      isBoundedString(id, ARTIFACT_LIMITS.urlLength),
    )
  );
}

export function isOptionalCalculation(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) &&
      isBoundedList(value.lines, 1, ARTIFACT_LIMITS.calculationLines, (line) =>
        isBoundedString(line, ARTIFACT_LIMITS.calculationLineLength),
      ))
  );
}
