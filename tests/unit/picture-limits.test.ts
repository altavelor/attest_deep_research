import { PICTURE_LIMITS, pictureLimitFor } from "@core/media";

describe("picture limits", () => {
  it("allows four pictures per call and 6, 12 and 24 per run by work level", () => {
    expect(PICTURE_LIMITS).toEqual({
      conservative: { perCall: 4, perRun: 6 },
      balanced: { perCall: 4, perRun: 12 },
      thorough: { perCall: 4, perRun: 24 },
    });
    expect(pictureLimitFor("thorough")).toBe(24);
  });
});
