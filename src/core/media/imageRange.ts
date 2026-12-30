export interface ImagePosition {
  kind: "offset";
  at: number;
}

export interface ImageRange {
  kind: "offset";
  start: number;
  end: number;
}

/** Returns the images positioned in the half-open range, leaving out those without a position. */
export function imagesInRange<T extends { position?: ImagePosition }>(
  images: readonly T[],
  range: ImageRange,
): T[] {
  return images.filter(
    ({ position }) =>
      position !== undefined && position.at >= range.start && position.at < range.end,
  );
}
