import type { CapabilityState, VisionCapabilitySettings, VisionProbeAudit } from "./contracts";
import type { ChatModelProfile } from "../types";

export type { VisionCapabilitySettings, VisionProbeAudit } from "./contracts";

export type VisionCapabilitySource = "probe" | "advertised" | "format-default";

export function createVisionCapabilitySettings(): VisionCapabilitySettings {
  return { formatDefault: false };
}

/**
 * Turns what the provider advertises for a model into a vision setting. An
 * unknown listing entry leaves the layer undefined, so a missing field is never
 * read as a negative.
 */
export function advertisedVisionCapability(model: {
  capabilitySnapshot?: { vision?: CapabilityState };
}): VisionCapabilitySettings {
  const state = model.capabilitySnapshot?.vision;
  return {
    formatDefault: false,
    ...(state === "supported" || state === "unsupported"
      ? { advertised: state === "supported" }
      : {}),
  };
}

/** Applies the precedence probe, advertised, format default. */
export function resolveVisionCapability(settings?: VisionCapabilitySettings): {
  supported: boolean;
  provenance: VisionCapabilitySource;
} {
  if (typeof settings?.probe === "boolean") {
    return { supported: settings.probe, provenance: "probe" };
  }
  if (typeof settings?.advertised === "boolean") {
    return { supported: settings.advertised, provenance: "advertised" };
  }
  return { supported: settings?.formatDefault === true, provenance: "format-default" };
}

/** A probe result wins both ways, unlike tools where an advertised value survives a failed probe. */
export function visionVerified(profile: Pick<ChatModelProfile, "capabilities">): boolean {
  const vision = profile.capabilities?.vision;
  return (vision?.probe ?? vision?.advertised) === true;
}

export function withVisionProbe(
  settings: VisionCapabilitySettings | undefined,
  probe: boolean,
  audit: VisionProbeAudit,
): VisionCapabilitySettings {
  const base = settings ?? createVisionCapabilitySettings();
  return {
    formatDefault: base.formatDefault,
    ...(typeof base.advertised === "boolean" ? { advertised: base.advertised } : {}),
    probe,
    probeAudit: audit,
  };
}

/**
 * Copies a stored vision setting, or drops anything that is not an object, such
 * as the old boolean. Saved data is untrusted, so a malformed audit is dropped.
 */
export function cloneVisionCapability(value: unknown): VisionCapabilitySettings | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const stored = value as Partial<VisionCapabilitySettings>;
  const audit = stored.probeAudit;
  return {
    formatDefault: stored.formatDefault === true,
    ...(typeof stored.advertised === "boolean" ? { advertised: stored.advertised } : {}),
    ...(typeof stored.probe === "boolean" ? { probe: stored.probe } : {}),
    ...(typeof audit === "object" && audit !== null && Array.isArray(audit.expected)
      ? { probeAudit: { ...audit, expected: [...audit.expected] } }
      : {}),
  };
}
