import { Notice } from "obsidian";

import type AttestPlugin from "@apps/obsidian/main";
import { ChatModelClient } from "@adapters/model-provider";
import {
  type CapabilityVerificationState,
  type CapabilityState,
  type ChatModelProfile,
  type DiscoveredModel,
  type ModelCapabilitySnapshot,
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
      const current = plugin.settings.chatModelProfiles.find(
        (profile) =>
          profile.id === target.profileId &&
          profile.serverProfileId === target.serverProfileId &&
          profile.modelName === target.modelName,
      );
      if (!current) return;
      context.publish({ vision: "failed" });
      new Notice(
        plugin.translate("settings.prober.visionCapabilityDetectionFailed", {
          profile: context.profileName,
        }),
      );
    },
  };
}

export const OLLAMA_VISION_TIMEOUT_MS = 5_000;

export interface OllamaVisionLookup {
  models: DiscoveredModel[];
  answers: Map<string, CapabilityState>;
}

/**
 * Asks an Ollama server, which lists no capabilities in its OpenAI-compatible
 * model list, whether each configured chat profile's model accepts images. The
 * lookups run together under a short deadline each. Other servers and failed or
 * unreadable answers leave the listing untouched.
 */
export async function fetchOllamaVisionFor(
  context: { plugin: AttestPlugin; server: ServerProfile; fetch: typeof fetch },
  models: DiscoveredModel[],
): Promise<OllamaVisionLookup> {
  const { plugin, server } = context;
  const answers = new Map<string, CapabilityState>();
  if (resolveProviderDialect(server.baseUrl).id !== "openai-compatible") return { models, answers };
  const configured = new Set(
    plugin.settings.chatModelProfiles
      .filter((profile) => profile.serverProfileId === server.id)
      .map((profile) => profile.modelName),
  );
  await Promise.all(
    models
      .filter((model) => configured.has(model.id))
      .map(async (model) => {
        const vision = await fetchOllamaVision(server, model.id, {
          logger: plugin.logger,
          fetch: context.fetch,
          timeoutMs: OLLAMA_VISION_TIMEOUT_MS,
        });
        if (vision !== undefined) answers.set(model.id, vision ? "supported" : "unsupported");
      }),
  );
  return {
    models: models.map((model) => {
      const vision = answers.get(model.id);
      return vision === undefined
        ? model
        : {
            ...model,
            capabilitySnapshot: {
              ...(model.capabilitySnapshot ?? unknownSnapshot(new Date().toISOString())),
              vision,
            },
          };
    }),
    answers,
  };
}

/**
 * Chooses what to cache for a listed model. A listing snapshot replaces the entry as before;
 * an Ollama answer alone only sets `vision` on what is already cached, so observed and probed
 * reasoning data survives.
 */
export function snapshotForCache(
  existing: ModelCapabilitySnapshot | undefined,
  listed: ModelCapabilitySnapshot | undefined,
  answer: CapabilityState | undefined,
): ModelCapabilitySnapshot | undefined {
  if (listed) return answer === undefined ? listed : { ...listed, vision: answer };
  if (answer === undefined) return undefined;
  return { ...(existing ?? unknownSnapshot(new Date().toISOString())), vision: answer };
}
