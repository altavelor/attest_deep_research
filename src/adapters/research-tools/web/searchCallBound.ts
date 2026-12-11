const ESTIMATED_HANDLE_CHARS = 120;

export interface BoundedHit {
  queryIndex: number;
  position: number;
}

/** Orders hits round-robin by their position in each query, so every query keeps its best hits first. */
export function interleaveByPosition<T extends BoundedHit>(
  perQuery: readonly (readonly T[])[],
): T[] {
  const ordered: T[] = [];
  const depth = Math.max(0, ...perQuery.map((hits) => hits.length));
  for (let position = 0; position < depth; position += 1) {
    for (const hits of perQuery) {
      const hit = hits[position];
      if (hit) ordered.push(hit);
    }
  }
  return ordered;
}

/** Estimates the serialized size of a result entry before its handle ids exist, as an array element. */
export function estimatedEntryChars(entry: object): number {
  return JSON.stringify(entry).length + ESTIMATED_HANDLE_CHARS + 1;
}

/** Returns the serialized size of an array holding no entries yet. */
export const EMPTY_RESULTS_CHARS = 1;
