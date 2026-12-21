import { ChatImagePart, ChatModelProvider } from "@core/agent";
import { AttestError, isAttestError } from "@core/errors";
import { checkVisionReply, createVisionProbe, readImageDimensions } from "@core/media";
import type { VisionProbeAudit } from "../capabilities/contracts";

const PROBE_MAX_TOKENS = 256;
const REJECTION_STATUSES = new Set([400, 415, 422]);
const MAX_AUDIT_REPLY_CHARS = 300;

export interface VisionProbeOptions {
  provider: ChatModelProvider;
  model: string;
  signal?: AbortSignal;
  random?: () => number;
}

export interface VisionProbeResult {
  supported: boolean;
  audit: VisionProbeAudit;
}

/**
 * Sends one synthetic picture and checks that the model names its four colours.
 * A provider that rejects the image gives a negative; cancellation, timeouts,
 * rate limits, server and network errors, and an answer cut off before any text
 * throw, so no negative is stored for a failure that says nothing about vision.
 */
export async function probeVisionCapability(
  options: VisionProbeOptions,
): Promise<VisionProbeResult> {
  const probe = createVisionProbe(options.random ?? Math.random);
  const ranAt = new Date().toISOString();
  const audit = (outcome: VisionProbeAudit["outcome"], reply: string): VisionProbeAudit => ({
    ranAt,
    modelName: options.model,
    apiFormat: "openai-compatible",
    outcome,
    expected: probe.expected,
    reply: reply.slice(0, MAX_AUDIT_REPLY_CHARS),
  });
  let reply = "";
  let truncated = false;
  try {
    for await (const chunk of options.provider.streamChat({
      model: options.model,
      messages: [{ role: "user", content: probe.prompt, images: [probeImagePart(probe.png)] }],
      maxTokens: PROBE_MAX_TOKENS,
      temperature: 0,
      reasoningEnabled: false,
      signal: options.signal,
    })) {
      reply += chunk.content;
      for (const event of chunk.events ?? []) {
        if (event.type === "complete") truncated = event.stopReason === "length";
      }
      if (chunk.isComplete) break;
    }
  } catch (error) {
    if (isImageRejection(error)) {
      return { supported: false, audit: audit("unsupported-rejected", rejectionText(error)) };
    }
    throw error;
  }
  if (!reply.trim() && truncated) {
    throw new AttestError({
      code: "MODEL_PROVIDER_UNAVAILABLE",
      message: "The vision probe ended before the model answered.",
      details: { reason: "vision-probe-truncated" },
    });
  }
  const supported = checkVisionReply(reply, probe.expected);
  return { supported, audit: audit(supported ? "supported" : "unsupported-ignored", reply) };
}

function probeImagePart(png: Uint8Array): ChatImagePart {
  const size = readImageDimensions(png, "png") ?? { width: 0, height: 0 };
  let binary = "";
  for (let offset = 0; offset < png.length; offset += 0x2000) {
    binary += String.fromCharCode(...png.subarray(offset, offset + 0x2000));
  }
  return { handle: "vision-probe", mimeType: "image/png", base64: btoa(binary), ...size };
}

function isImageRejection(error: unknown): error is AttestError {
  const status = isAttestError(error) ? error.details?.status : undefined;
  return typeof status === "number" && REJECTION_STATUSES.has(status);
}

function rejectionText(error: AttestError): string {
  const providerMessage = error.details?.providerMessage;
  return typeof providerMessage === "string" && providerMessage ? providerMessage : error.message;
}
