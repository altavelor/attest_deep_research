import type { ResearchPreset } from "@core/research/deepResearch/types";

export const MAX_PICTURES_PER_CALL = 4;

export const MAX_PICTURE_BYTES_PER_RUN = 24 * 1024 * 1024;

export const MAX_PICTURE_QUESTION_CHARS = 300;

export const PICTURE_LIMITS: Readonly<Record<ResearchPreset, { perCall: number; perRun: number }>> =
  {
    conservative: { perCall: MAX_PICTURES_PER_CALL, perRun: 6 },
    balanced: { perCall: MAX_PICTURES_PER_CALL, perRun: 12 },
    thorough: { perCall: MAX_PICTURES_PER_CALL, perRun: 24 },
  };

/** Returns how many pictures a run at the given work level may show the model in all. */
export function pictureLimitFor(level: ResearchPreset): number {
  return PICTURE_LIMITS[level].perRun;
}
