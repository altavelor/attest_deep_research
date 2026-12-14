import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_INDEX_PROFILE,
  DEFAULT_SETTINGS,
  type AttestSettings,
  type PluginDebugLogger,
} from "@adapters/settings";
import { chatWebPageLimits } from "@apps/obsidian/composition/chatWebLimits";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { resolveChatWebEmbedding } from "@apps/obsidian/composition/indexingFactory";
import { openChatWebSources } from "@apps/obsidian/composition/webSearchFactory";
import { fakeChatWebPages } from "../support/chatWebPagesFake";

function settings(webIndex: Partial<AttestSettings["webIndex"]> = {}): AttestSettings {
  const profile = (id: string) => ({
    id,
    name: id,
    serverProfileId: "server",
    modelName: `${id}-model`,
    createdAt: "",
    updatedAt: "",
  });
  return {
    ...DEFAULT_SETTINGS,
    webIndex: { ...DEFAULT_SETTINGS.webIndex, ...webIndex },
    serverProfiles: [
      {
        id: "server",
        name: "Server",
        apiFormat: "openai-compatible",
        baseUrl: "http://localhost:1234/v1",
        createdAt: "",
        updatedAt: "",
      },
    ],
    embeddingModelProfiles: [profile("vault"), profile("web")],
    indexProfiles: [
      { ...DEFAULT_INDEX_PROFILE, embeddingModelProfileId: "vault", isSuspended: false },
    ],
  };
}

describe("web index composition", () => {
  it("embeds pages with the model the web index names, or with none", () => {
    let current = settings();
    const resolve = () =>
      resolveChatWebEmbedding({
        getSettings: () => current,
        translator: { t: String },
      } as unknown as CompositionContext);
    const chosen = { model: "embedding", embeddingModelProfileId: "web" } as const;

    expect(resolve()?.model).toBe("vault-model");
    current.indexProfiles[0] = { ...current.indexProfiles[0], isSuspended: true };
    expect(resolve()).toBeNull();
    current = settings(chosen);
    current.indexProfiles[0] = { ...current.indexProfiles[0], isSuspended: true, chunkSize: 321 };
    expect(resolve()).toMatchObject({ model: "web-model", chunkSize: 321 });
    current = settings({ ...chosen, embeddingModelProfileId: "removed" });
    expect(resolve()).toBeNull();
    current = settings({ ...chosen, enabled: false });
    expect(resolve()).toBeNull();
  });

  it("follows changed size limits without a restart and sets no total limit while off", () => {
    let current = settings();
    const limits = chatWebPageLimits(() => current, false);
    expect([limits.maxBytes, limits.totalBytes]).toEqual([50_000_000, 500_000_000]);

    current = settings({ chatLimitMb: 20, totalLimitMb: 300 });
    expect([limits.maxBytes, limits.totalBytes]).toEqual([20_000_000, 300_000_000]);
    current = settings({ enabled: false });
    expect(limits.totalBytes).toBe(Number.POSITIVE_INFINITY);
  });

  it("offers rereading in the sources view only while the web index is on", () => {
    const logger = { logError: vi.fn() } as unknown as PluginDebugLogger;
    const open = (current: AttestSettings) =>
      openChatWebSources(current, logger, fakeChatWebPages(), { sources: [] } as never);

    expect(open(settings({ chatLimitMb: 20 }))).toMatchObject({
      limitMb: 20,
      reader: expect.anything(),
    });
    expect(open(settings({ enabled: false }))).not.toHaveProperty("reader");
  });
});
