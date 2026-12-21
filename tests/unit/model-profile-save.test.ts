import { mergeChatProfileSettingsPreservingProbe } from "@adapters/settings";
import {
  createToolCapabilitySettings,
  createVisionCapabilitySettings,
  withProbeResults,
} from "@adapters/settings";

describe("chat model profile save", () => {
  it("preserves probe-owned capabilities when saving edited form fields", () => {
    const current = {
      id: "chat-1",
      name: "Existing",
      serverProfileId: "server-1",
      modelName: "model-1",
      toolsEnabled: false,
      noteMutationAccess: false,
      reasoning: { mode: "on" as const, summary: "off" as const },
      reasoningCapabilities: {
        source: "probe" as const,
        responses: true,
        continuation: true,
        summary: false,
        efforts: ["low"],
      },
      capabilities: {
        chat: true,
        embeddings: false,
        tools: true,
        toolCalling: withProbeResults(createToolCapabilitySettings(), { calls: true }),
        vision: { formatDefault: false, probe: true },
        detectionSource: "probe" as const,
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const updated = {
      ...current,
      name: "Renamed",
      capabilities: {
        ...current.capabilities,
        tools: false,
        vision: createVisionCapabilitySettings(),
      },
      reasoningCapabilities: undefined,
    };

    expect(mergeChatProfileSettingsPreservingProbe(current, updated)).toMatchObject({
      name: "Renamed",
      capabilities: {
        tools: true,
        toolCalling: current.capabilities.toolCalling,
        vision: { probe: true },
      },
      reasoningCapabilities: current.reasoningCapabilities,
    });
  });

  it("adopts metadata capabilities of the same model when no probe exists", () => {
    const current = {
      id: "chat-1",
      name: "Existing",
      serverProfileId: "server-1",
      modelName: "model-1",
      toolsEnabled: false,
      noteMutationAccess: false,
      reasoning: { mode: "auto" as const, summary: "off" as const },
      capabilities: {
        chat: true,
        embeddings: false,
        toolCalling: createToolCapabilitySettings(false),
        detectionSource: "format-default" as const,
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const updated = {
      ...current,
      toolsEnabled: true,
      reasoningCapabilities: {
        source: "metadata" as const,
        responses: false,
        continuation: false,
        summary: false,
        efforts: ["low", "high"],
      },
      capabilities: { ...current.capabilities, toolCalling: createToolCapabilitySettings(true) },
    };

    expect(mergeChatProfileSettingsPreservingProbe(current, updated)).toMatchObject({
      toolsEnabled: true,
      capabilities: { toolCalling: { formatDefault: { calls: true } } },
      reasoningCapabilities: { source: "metadata", efforts: ["low", "high"] },
    });
  });

  it("drops probe-owned capabilities when the server or model changes", () => {
    const current = {
      id: "chat-1",
      name: "Existing",
      serverProfileId: "server-1",
      modelName: "model-1",
      toolsEnabled: true,
      noteMutationAccess: true,
      reasoning: { mode: "on" as const, summary: "off" as const },
      reasoningCapabilities: {
        source: "probe" as const,
        responses: true,
        continuation: true,
        summary: false,
        efforts: ["low"],
      },
      capabilities: {
        chat: true,
        embeddings: false,
        tools: true,
        toolCalling: withProbeResults(createToolCapabilitySettings(), { calls: true }),
        vision: { formatDefault: false, probe: true },
        detectionSource: "probe" as const,
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const updated = {
      ...current,
      modelName: "model-2",
      name: "Renamed",
    };

    const merged = mergeChatProfileSettingsPreservingProbe(current, updated);
    expect(merged.capabilities?.tools).toBeUndefined();
    expect(merged.capabilities?.toolCalling?.probe).toBeUndefined();
    expect(merged.capabilities?.vision).toEqual({ formatDefault: false });
    expect(merged.reasoningCapabilities).toBeUndefined();
  });
});
