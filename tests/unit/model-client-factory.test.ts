import { DEFAULT_PROVIDER_TIMEOUT_MS } from "@adapters/model-provider/common/http";
import type { ChatModelProfile, ServerProfile } from "@adapters/settings";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { createResponsesRoundProvider } from "@apps/obsidian/composition/modelClientFactory";
import { abortedPastDeadline } from "../support/timers";

const transport = vi.hoisted(() => ({ current: null as typeof fetch | null }));

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

vi.mock("@apps/obsidian/modelProviderRuntime", () => ({
  resolveProviderFetch: () => transport.current,
}));

const server = { baseUrl: "http://x/v1" } as ServerProfile;
const profile = {
  modelName: "m",
  reasoningCapabilities: {
    source: "manual",
    responses: true,
    continuation: true,
    summary: false,
    efforts: [],
  },
} as unknown as ChatModelProfile;
const ctx = { logger: undefined } as unknown as CompositionContext;

describe("Responses round provider composition", () => {
  it("passes the generation timeout to the Responses client and its Chat Completions fallback", async () => {
    const fallback = { enabled: true, effort: "high", summary: "off" } as const;
    for (const [reasoning, options, aborted] of [
      [fallback, {}, true],
      [fallback, { generationTimeoutMs: null }, false],
      [undefined, {}, true],
      [undefined, { generationTimeoutMs: null }, false],
    ] as const) {
      const outcome = await abortedPastDeadline(DEFAULT_PROVIDER_TIMEOUT_MS, (fetch, signal) => {
        transport.current = fetch;
        const provider = createResponsesRoundProvider(
          ctx,
          profile,
          server,
          "responses",
          { enabled: false, summary: "off" },
          options,
        )!;
        return provider.runRound({
          model: "m",
          messages: [{ role: "user", content: "Hi" }],
          ...(reasoning ? { reasoning } : {}),
          signal,
        });
      });
      expect(outcome, `${reasoning ? "fallback" : "primary"} ${JSON.stringify(options)}`).toBe(
        aborted,
      );
    }
  });
});
