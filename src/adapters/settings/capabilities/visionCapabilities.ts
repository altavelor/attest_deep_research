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

const VISION_OUTCOMES: readonly VisionProbeAudit["outcome"][] = [
  "supported",
  "unsupported-rejected",
  "unsupported-ignored",
];
const MAX_AUDIT_TEXT = 300;
const MAX_AUDIT_IDENTITY = 200;
const MAX_AUDIT_EXPECTED = 4;
const MAX_AUDIT_WORD = 32;

/**
 * Copies a stored vision setting field by field, or drops anything that is not
 * an object, such as the old boolean. Saved data is untrusted, so an audit that
 * lacks a required field is dropped and every text and list is bounded.
 */
export function cloneVisionCapability(value: unknown): VisionCapabilitySettings | undefined {
  if (!isPlainObject(value)) return undefined;
  const audit = readVisionAudit(value.probeAudit);
  return {
    formatDefault: value.formatDefault === true,
    ...(typeof value.advertised === "boolean" ? { advertised: value.advertised } : {}),
    ...(typeof value.probe === "boolean" ? { probe: value.probe } : {}),
    ...(audit ? { probeAudit: audit } : {}),
  };
}

/** Keeps the images switch only when it is a real boolean. */
export function readImagesEnabled(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readVisionAudit(value: unknown): VisionProbeAudit | undefined {
  if (!isPlainObject(value)) return undefined;
  const { ranAt, modelName, reply, outcome, apiFormat, expected } = value;
  if (
    typeof ranAt !== "string" ||
    typeof modelName !== "string" ||
    typeof reply !== "string" ||
    apiFormat !== "openai-compatible" ||
    !VISION_OUTCOMES.includes(outcome as VisionProbeAudit["outcome"]) ||
    !Array.isArray(expected)
  ) {
    return undefined;
  }
  return {
    ranAt: ranAt.slice(0, MAX_AUDIT_IDENTITY),
    modelName: modelName.slice(0, MAX_AUDIT_IDENTITY),
    apiFormat,
    outcome: outcome as VisionProbeAudit["outcome"],
    expected: expected
      .filter((word): word is string => typeof word === "string")
      .slice(0, MAX_AUDIT_EXPECTED)
      .map((word) => word.slice(0, MAX_AUDIT_WORD)),
    reply: reply.slice(0, MAX_AUDIT_TEXT),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
