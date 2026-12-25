import {
  advertisedVisionCapability,
  resolveEffectiveImages,
  resolveVisionCapability,
  visionVerified,
  withVisionProbe,
} from "@adapters/settings";
import type { VisionCapabilitySettings, VisionProbeAudit } from "@adapters/settings";

const audit: VisionProbeAudit = {
  ranAt: "2026-01-01T00:00:00.000Z",
  modelName: "model",
  apiFormat: "openai-compatible",
  outcome: "supported",
  expected: ["red", "green", "blue", "white"],
  reply: "red, green, blue, white",
};

function profile(vision?: VisionCapabilitySettings, imagesEnabled?: boolean) {
  return {
    imagesEnabled,
    capabilities: { chat: true, embeddings: false, detectionSource: "probe" as const, vision },
  };
}

describe("vision capability layers", () => {
  it("lets a probe win over the advertised value both ways and keeps unknown as not verified", () => {
    const advertisedYes = advertisedVisionCapability({
      capabilitySnapshot: { vision: "supported" },
    });
    const advertisedNo = advertisedVisionCapability({
      capabilitySnapshot: { vision: "unsupported" },
    });
    const unknown = advertisedVisionCapability({ capabilitySnapshot: { vision: "unknown" } });

    expect(advertisedNo).toEqual({ formatDefault: false, advertised: false });
    expect(unknown).toEqual({ formatDefault: false });
    expect(resolveVisionCapability(withVisionProbe(advertisedNo, true, audit))).toEqual({
      supported: true,
      provenance: "probe",
    });
    expect(resolveVisionCapability(withVisionProbe(advertisedYes, false, audit))).toEqual({
      supported: false,
      provenance: "probe",
    });
    expect(resolveVisionCapability(advertisedYes)).toEqual({
      supported: true,
      provenance: "advertised",
    });
    expect(resolveVisionCapability(undefined)).toEqual({
      supported: false,
      provenance: "format-default",
    });
    expect(
      [
        withVisionProbe(advertisedNo, true, audit),
        withVisionProbe(advertisedYes, false, audit),
        advertisedYes,
        unknown,
        undefined,
      ].map((vision) => visionVerified(profile(vision))),
    ).toEqual([true, false, true, false, false]);
    expect(withVisionProbe(advertisedYes, true, audit)).toEqual({
      formatDefault: false,
      advertised: true,
      probe: true,
      probeAudit: audit,
    });
  });

  it("enables images only when the switch is not off and vision is verified", () => {
    const verified: VisionCapabilitySettings = { formatDefault: false, probe: true };

    expect(resolveEffectiveImages(profile(verified, false))).toBe(false);
    expect(resolveEffectiveImages(profile(verified, undefined))).toBe(true);
    expect(resolveEffectiveImages(profile(verified, true))).toBe(true);
    expect(resolveEffectiveImages(profile(undefined, true))).toBe(false);
  });
});
