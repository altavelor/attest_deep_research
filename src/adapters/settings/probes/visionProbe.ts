import { ChatImagePart, ChatModelProvider } from "@core/agent";
import { AttestError, isAttestError } from "@core/errors";
import { scheduleTimeout } from "@shared";
import { checkVisionReply, createVisionProbe, readImageDimensions } from "@core/media";
import type { VisionProbeAudit } from "../capabilities/contracts";

const PROBE_MAX_TOKENS = 256;
const REJECTION_STATUSES = new Set([400, 415, 422]);
export const MAX_AUDIT_REPLY_CHARS = 300;
export const VISION_PROBE_TIMEOUT_MS = 60_000;
export const MAX_PROBE_REPLY_CHARS = 4_000;

export interface VisionProbeOptions {
  provider: ChatModelProvider;
  model: string;
  signal?: AbortSignal;
  random?: () => number;
  timeoutMs?: number;
}

export interface VisionProbeResult {
  supported: boolean;
  audit: VisionProbeAudit;
}

/**
 * Sends one synthetic picture and checks that the model names its four colours.
 * A provider that rejects the image gives a negative; cancellation, timeouts,
 * rate limits, server and network errors, a deadline, and an answer cut off
 * before it could be judged throw, so no negative is stored for a failure that
 * says nothing about vision. Reading stops once the reply passes a size cap.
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
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) forwardAbort();
  else options.signal?.addEventListener("abort", forwardAbort, { once: true });
  const timer = scheduleTimeout(
    () => controller.abort(new DOMException("The vision probe timed out.", "TimeoutError")),
    options.timeoutMs ?? VISION_PROBE_TIMEOUT_MS,
  );
  try {
    for await (const chunk of options.provider.streamChat({
      model: options.model,
      messages: [{ role: "user", content: probe.prompt, images: [probeImagePart(probe.png)] }],
      maxTokens: PROBE_MAX_TOKENS,
      temperature: 0,
      reasoningEnabled: false,
      signal: controller.signal,
    })) {
      reply += chunk.content;
      for (const event of chunk.events ?? []) {
        if (event.type === "complete") truncated = event.stopReason === "length";
      }
      if (chunk.isComplete || reply.length > MAX_PROBE_REPLY_CHARS) break;
    }
    if (controller.signal.aborted) throw controller.signal.reason;
  } catch (error) {
    if (isImageRejection(error)) {
      return { supported: false, audit: audit("unsupported-rejected", rejectionText(error)) };
    }
    throw error;
  } finally {
    timer.cancel();
    options.signal?.removeEventListener("abort", forwardAbort);
    controller.abort();
  }
  const supported = checkVisionReply(reply, probe.expected);
  if (!supported && truncated) {
    throw new AttestError({
      code: "MODEL_PROVIDER_UNAVAILABLE",
      message: "The vision probe ended before the model's answer was complete.",
      details: { reason: "vision-probe-truncated" },
    });
  }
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
