import { crc32, inflateSync } from "node:zlib";

import {
  MAX_AUDIT_REPLY_CHARS,
  MAX_PROBE_REPLY_CHARS,
  VISION_PROBE_TIMEOUT_MS,
  probeVisionCapability,
} from "@adapters/settings";
import type { ChatModelProvider, ChatRequest, ChatResponseChunk } from "@core/agent";
import { AttestError } from "@core/errors";
import { VISION_PROBE_COLORS, checkVisionReply, createVisionProbe } from "@core/media";
import { encodePng } from "@core/media/pngEncode";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

interface DecodedPng {
  width: number;
  height: number;
  pixels: Uint8Array;
  crcsValid: boolean;
}

function decodePng(png: Uint8Array): DecodedPng {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let crcsValid = true;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    const body = png.subarray(offset + 8, offset + 8 + length);
    const stored = view.getUint32(offset + 8 + length);
    crcsValid &&= stored === crc32(png.subarray(offset + 4, offset + 8 + length));
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
    }
    if (type === "IDAT") idat.push(Buffer.from(body));
    offset += 12 + length;
  }
  const raw = new Uint8Array(inflateSync(Buffer.concat(idat)));
  const pixels = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row += 1) {
    pixels.set(
      raw.subarray(row * (width * 3 + 1) + 1, (row + 1) * (width * 3 + 1)),
      row * width * 3,
    );
  }
  return { width, height, pixels, crcsValid };
}

function pixelAt(image: DecodedPng, x: number, y: number): number[] {
  const index = (y * image.width + x) * 3;
  return [...image.pixels.subarray(index, index + 3)];
}

describe("vision probe image", () => {
  it("draws the expected colours in the four quadrants of a valid 64x64 PNG", () => {
    const draws = [0, 0.2, 0.5, 0.99];
    const probe = createVisionProbe(() => draws.shift() ?? 0);
    const image = decodePng(probe.png);
    expect([...probe.png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect([image.width, image.height, image.crcsValid]).toEqual([64, 64, true]);
    expect(probe.expected).toEqual(["red", "green", "orange", "white"]);
    const named = (name: string) => [...VISION_PROBE_COLORS.find((c) => c.name === name)!.rgb];
    expect([pixelAt(image, 16, 16), pixelAt(image, 48, 16)]).toEqual([
      named("red"),
      named("green"),
    ]);
    expect([pixelAt(image, 16, 48), pixelAt(image, 48, 48)]).toEqual([
      named("orange"),
      named("white"),
    ]);
    for (const name of probe.expected) expect(probe.prompt).toContain(name);
  });

  it("splits large pictures into several stored blocks and rejects mismatched pixel data", () => {
    const rgb = new Uint8Array(150 * 150 * 3).fill(7);
    const image = decodePng(encodePng(150, 150, rgb));
    expect([image.width, image.height, image.crcsValid]).toEqual([150, 150, true]);
    expect(Buffer.from(image.pixels).equals(Buffer.from(rgb))).toBe(true);
    expect(() => encodePng(2, 2, new Uint8Array(3))).toThrow(RangeError);
    expect(() => encodePng(0, 2, new Uint8Array(0))).toThrow(RangeError);
  });
});

describe("checkVisionReply", () => {
  it("accepts the colours in order and rejects a wrong order, a missing colour and extras", () => {
    const expected = ["red", "green", "red", "white"];
    expect(checkVisionReply("Red, GREEN, red and White.", expected)).toBe(true);
    expect(checkVisionReply("green, red, red, white", expected)).toBe(false);
    expect(checkVisionReply("red, green, red", expected)).toBe(false);
    expect(checkVisionReply("red, green, red, white, blue", expected)).toBe(false);
  });
});

class FakeProvider implements ChatModelProvider {
  readonly requests: ChatRequest[] = [];
  constructor(private readonly respond: () => ChatResponseChunk[] | Error) {}
  async listModels(): Promise<string[]> {
    return ["m"];
  }
  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    this.requests.push(request);
    const result = this.respond();
    if (result instanceof Error) throw result;
    yield* result;
  }
}

const FIXED_RANDOM = () => 0;
const EXPECTED_REPLY = "red, red, red, red";

function httpError(status: number, providerMessage?: string): AttestError {
  return new AttestError({
    code: "MODEL_PROVIDER_UNAVAILABLE",
    message: `Provider returned HTTP ${status}.`,
    details: { status, ...(providerMessage ? { providerMessage } : {}) },
  });
}

describe("probeVisionCapability", () => {
  it("sends the probe image as one deterministic request and judges the reply", async () => {
    const correct = new FakeProvider(() => [
      { content: "red, red", isComplete: false },
      { content: ", red, red", isComplete: true },
    ]);
    const supported = await probeVisionCapability({
      provider: correct,
      model: "m",
      random: FIXED_RANDOM,
    });
    const [request] = correct.requests;
    expect(request).toMatchObject({
      model: "m",
      maxTokens: 256,
      temperature: 0,
      reasoningEnabled: false,
    });
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0].images).toMatchObject([
      { mimeType: "image/png", width: 64, height: 64 },
    ]);
    expect(supported).toMatchObject({
      supported: true,
      audit: {
        outcome: "supported",
        modelName: "m",
        apiFormat: "openai-compatible",
        expected: ["red", "red", "red", "red"],
        reply: EXPECTED_REPLY,
      },
    });

    const ignored = await probeVisionCapability({
      provider: new FakeProvider(() => [{ content: "no ".repeat(200), isComplete: true }]),
      model: "m",
      random: FIXED_RANDOM,
    });
    expect(ignored).toMatchObject({
      supported: false,
      audit: { outcome: "unsupported-ignored" },
    });
    expect(ignored.audit.reply).toHaveLength(MAX_AUDIT_REPLY_CHARS);
  });

  it("treats a rejected image as unsupported and every other failure as no answer", async () => {
    for (const status of [400, 415, 422]) {
      const result = await probeVisionCapability({
        provider: new FakeProvider(() => httpError(status, "image input is not supported")),
        model: "m",
      });
      expect(result).toMatchObject({
        supported: false,
        audit: { outcome: "unsupported-rejected", reply: "image input is not supported" },
      });
    }
    const failures = [httpError(429), httpError(500), httpError(404), new Error("offline")];
    for (const failure of failures) {
      await expect(
        probeVisionCapability({ provider: new FakeProvider(() => failure), model: "m" }),
      ).rejects.toBe(failure);
    }
    const cutOffWith = (content: string) =>
      new FakeProvider(() => [
        { content, isComplete: true, events: [{ type: "complete", stopReason: "length" }] },
      ]);
    for (const partial of ["", "red, gre"]) {
      await expect(
        probeVisionCapability({
          provider: cutOffWith(partial),
          model: "m",
          random: FIXED_RANDOM,
        }),
      ).rejects.toThrow("The vision probe ended before the model's answer was complete.");
    }
    const cutOffAnswer = await probeVisionCapability({
      provider: cutOffWith(EXPECTED_REPLY),
      model: "m",
      random: FIXED_RANDOM,
    });
    expect(cutOffAnswer.supported).toBe(true);
  });

  it("stops reading past the reply cap and ends on a deadline or a caller abort without a verdict", async () => {
    let chunks = 0;
    const rambling: ChatModelProvider = {
      listModels: async () => [],
      async *streamChat() {
        for (;;) {
          chunks += 1;
          yield { content: "x".repeat(MAX_PROBE_REPLY_CHARS / 2 + 1), isComplete: false };
        }
      },
    };
    const capped = await probeVisionCapability({ provider: rambling, model: "m" });
    expect([capped.supported, chunks]).toEqual([false, 2]);

    let seen: AbortSignal | undefined;
    const hanging: ChatModelProvider = {
      listModels: async () => [],
      async *streamChat(request) {
        seen = request.signal;
        await new Promise((_resolve, reject) =>
          request.signal?.addEventListener("abort", () => reject(request.signal?.reason), {
            once: true,
          }),
        );
        yield { content: "", isComplete: true };
      },
    };
    const timedOut = await runPastDeadline(VISION_PROBE_TIMEOUT_MS, () =>
      probeVisionCapability({ provider: hanging, model: "m" }).catch((error: unknown) => error),
    );
    expect(timedOut).toMatchObject({ name: "TimeoutError" });
    expect(seen?.aborted).toBe(true);

    const quiet: ChatModelProvider = {
      listModels: async () => [],
      async *streamChat(request) {
        await new Promise((resolve) =>
          request.signal?.addEventListener("abort", resolve, { once: true }),
        );
      },
    };
    const caller = new AbortController();
    const cancelled = probeVisionCapability({
      provider: quiet,
      model: "m",
      signal: caller.signal,
    }).catch((error: unknown) => error);
    caller.abort(new DOMException("Stopped", "AbortError"));
    expect(await cancelled).toMatchObject({ name: "AbortError" });
  });
});
