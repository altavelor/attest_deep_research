import type { RetrievedChunk } from "@core/model";

export function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function cloneChunk(chunk: RetrievedChunk): RetrievedChunk {
  return cloneValue(chunk);
}

/** Freezes a value and everything it holds, so a snapshot cannot be changed by its reader. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return value;
}
