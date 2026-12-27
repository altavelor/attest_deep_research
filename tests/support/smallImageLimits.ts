type ImagePolicy = typeof import("@core/media");

/** Lowers the per-document image guards in proportion, so a case can reach them without a large input. */
export function withSmallImageLimits(policy: ImagePolicy): Record<string, unknown> {
  return {
    ...policy,
    IMAGE_EXTRACTION_LIMITS: {
      ...policy.IMAGE_EXTRACTION_LIMITS,
      maxRefsPerDocument: 250,
      maxContextScanChars: 50_000,
    },
    MAX_PAGE_IMAGE_TAGS: 250,
  };
}
