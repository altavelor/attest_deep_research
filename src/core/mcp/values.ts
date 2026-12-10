export type UnknownRecord = Record<string, unknown>;

/** Narrows an unknown value to a plain object that is not an array. */
export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns the value when it is a string with visible content, otherwise undefined. */
export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** Cuts a string to the given number of characters. */
export function clip(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value;
}

/** Keeps the string elements of an array in order and without repeats. */
export function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string"))];
}

/** Parses an absolute URL and returns undefined when the text is not one. */
export function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}
