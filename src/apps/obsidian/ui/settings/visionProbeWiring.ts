import { Notice } from "obsidian";

import type AttestPlugin from "@apps/obsidian/main";
import { ChatModelClient } from "@adapters/model-provider";
import {
  type CapabilityVerificationState,
  type ChatModelProfile,
  type DiscoveredModel,
  type ServerProfile,
  type VisionProbeResult,
  fetchOllamaVision,
  probeVisionCapability,
  resolveProviderDialect,
  unknownSnapshot,
  withVisionProbe,
} from "@adapters/settings";

interface ProbeTarget {
  profileId: string;
  serverProfileId: string;
  modelName: string;
}

export interface VisionProbeContext {
  plugin: AttestPlugin;
  server: ServerProfile;
  target: ProbeTarget;
  profileName: string;
  fetch: typeof fetch;
  publish(state: Partial<CapabilityVerificationState>): void;
  update(update: (profile: ChatModelProfile) => void): Promise<void>;
}

/** Builds the vision task and its result and error handlers for `startChatProfileProbes`. */
export function startVisionProbe(context: VisionProbeContext) {
  const { plugin, server, target } = context;
  return {
    probeVision: () =>
      probeVisionCapability({
        provider: new ChatModelClient({
          baseUrl: server.baseUrl,
          apiKey: server.apiKey,
          logger: plugin.logger,
          fetch: context.fetch,
        }),
        model: target.modelName,
      }),
    onVision: async (result: VisionProbeResult) => {
      let saved: unknown;
      await context.update((profile) => {
        profile.capabilities ??= { chat: true, embeddings: false, detectionSource: "probe" };
        profile.capabilities.vision = withVisionProbe(
          profile.capabilities.vision,
          result.supported,
          result.audit,
        );
        saved = profile.capabilities.vision;
        context.publish({ vision: result.supported ? "verified" : "not-verified" });
      });
      plugin.logger.logProbeResult({
        probe: "vision-capabilities",
        profileId: target.profileId,
        model: target.modelName,
        received: result,
        saved,
      });
    },
    onVisionError: () => {
      context.publish({ vision: "failed" });
      new Notice(
        plugin.translate("settings.prober.visionCapabilityDetectionFailed", {
          profile: context.profileName,
        }),
      );
    },
  };
}

/**
 * Asks an Ollama server, which lists no capabilities in its OpenAI-compatible
 * model list, whether each configured chat profile's model accepts images, and
 * merges the answer into that model's snapshot. Other servers and failed or
 * unreadable answers leave the listing untouched.
 */
export async function fetchOllamaVisionFor(
  context: { plugin: AttestPlugin; server: ServerProfile; fetch: typeof fetch },
  models: DiscoveredModel[],
): Promise<DiscoveredModel[]> {
  const { plugin, server } = context;
  if (resolveProviderDialect(server.baseUrl).id !== "openai-compatible") return models;
  const configured = new Set(
    plugin.settings.chatModelProfiles
      .filter((profile) => profile.serverProfileId === server.id)
      .map((profile) => profile.modelName),
  );
  const merged: DiscoveredModel[] = [];
  for (const model of models) {
    const vision = configured.has(model.id)
      ? await fetchOllamaVision(server, model.id, { logger: plugin.logger, fetch: context.fetch })
      : undefined;
    merged.push(
      vision === undefined
        ? model
        : {
            ...model,
            capabilitySnapshot: {
              ...(model.capabilitySnapshot ?? unknownSnapshot(new Date().toISOString())),
              vision: vision ? "supported" : "unsupported",
            },
          },
    );
  }
  return merged;
}
