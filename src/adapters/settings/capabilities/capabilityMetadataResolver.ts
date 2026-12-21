import {
  ModelCapabilitySnapshot,
  ReasoningResponseFormat,
  reasoningEffortCandidates,
} from "./modelCapabilityCache";
import type { CapabilityState, ToolControlSupport } from "./contracts";
import type { ReasoningCapabilitySettings } from "../types";

export interface CapabilityMetadataResolver {
  resolve(metadata: unknown): Promise<ModelCapabilitySnapshot | undefined>;
}

export async function resolveWithMetadataResolvers(
  resolvers: CapabilityMetadataResolver[],
  metadata: unknown,
): Promise<ModelCapabilitySnapshot | undefined> {
  for (const resolver of resolvers) {
    try {
      const result = await resolver.resolve(metadata);
      if (result) return result;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function resolveCapabilityMetadata(
  metadata: unknown,
  checkedAt = new Date().toISOString(),
): ModelCapabilitySnapshot | undefined {
  if (!isRecord(metadata)) return undefined;
  const endpoints = stringArray(metadata.supported_endpoints);
  const parameters = stringArray(metadata.supported_parameters);
  const formats = stringArray(metadata.reasoning_formats).flatMap((value) => {
    const format = reasoningFormat(value);
    return format ? [format] : [];
  });
  const efforts = extractReasoningEfforts(metadata);
  const defaultEffort = extractDefaultEffort(metadata);
  const vision = visionSupport(metadata);
  if (
    vision === "unknown" &&
    endpoints.length === 0 &&
    parameters.length === 0 &&
    formats.length === 0 &&
    efforts.length === 0 &&
    !defaultEffort
  )
    return undefined;
  const supportsChat = endpoints.some((endpoint) => endpoint.includes("chat/completions"));
  const supportsResponses = endpoints.some((endpoint) => endpoint.includes("responses"));
  const supportsReasoningControl = parameters.some((parameter) =>
    ["reasoning", "reasoning_effort", "reasoning.effort"].includes(parameter),
  );
  const toolControls = toolControlSupport(metadata, parameters);
  return {
    protocols: {
      chatCompletions: supportsChat ? "supported" : "unknown",
      responses: supportsResponses ? "supported" : "unknown",
    },
    reasoning: {
      responseFormats: [...new Set(formats)],
      ...(supportsResponses && supportsReasoningControl ? { requestDialect: "responses" } : {}),
      visibleOutput: formats.length > 0 ? "supported" : "unknown",
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    },
    tools: toolsSupported(metadata, parameters) ? "supported" : "unknown",
    vision,
    toolControls,
    continuation: supportsResponses ? "supported" : "unknown",
    summary: parameters.some((parameter) => parameter.includes("summary"))
      ? "supported"
      : "unknown",
    source: "metadata",
    checkedAt,
    contractVersion: 1,
  };
}

const TOOL_PARAMETER_NAMES = ["tools", "tool_choice", "functions", "function_calling", "tool_use"];

/**
 * Recognises tool calling across the parameter names different OpenAI-compatible
 * providers publish, including the boolean capability flags some of them use.
 */
export function toolsSupported(metadata: unknown, parameters: string[]): boolean {
  if (parameters.some((parameter) => TOOL_PARAMETER_NAMES.includes(parameter))) return true;
  if (!isRecord(metadata)) return false;
  const capabilities = isRecord(metadata.capabilities) ? metadata.capabilities : undefined;
  return [
    metadata.function_calling,
    metadata.supports_tools,
    capabilities?.function_calling,
    capabilities?.tools,
    capabilities?.tool_calling,
  ].some((value) => value === true);
}

/**
 * Reads image input from the signals providers publish: input modalities
 * (OpenRouter), a `vision` flag (LM Studio, Mistral), `image_input.supported`
 * (Anthropic), a `vlm` type or a capability list naming vision (LM Studio, Ollama).
 * A missing key is unknown, never unsupported; only an explicit false or a
 * modality list without `image` is a negative.
 */
export function visionSupport(metadata: unknown): CapabilityState {
  if (!isRecord(metadata)) return "unknown";
  const architecture = isRecord(metadata.architecture) ? metadata.architecture : undefined;
  const capabilities = isRecord(metadata.capabilities) ? metadata.capabilities : undefined;
  const imageInput = isRecord(capabilities?.image_input) ? capabilities.image_input : undefined;
  const modalities = stringArray(architecture?.input_modalities).map((item) => item.toLowerCase());
  const listed = Array.isArray(metadata.capabilities) ? stringArray(metadata.capabilities) : [];
  if (modalities.includes("image") || listed.includes("vision") || metadata.type === "vlm") {
    return "supported";
  }
  if (capabilities?.vision === true || imageInput?.supported === true) return "supported";
  if (capabilities?.vision === false || imageInput?.supported === false) return "unsupported";
  return modalities.length > 0 ? "unsupported" : "unknown";
}

/** Reads which tool-choice controls the provider advertises for a model. */
export function toolControlSupport(metadata: unknown, parameters: string[]): ToolControlSupport {
  const choice =
    parameters.includes("tool_choice") || (isRecord(metadata) && metadata.tool_choice === true);
  return {
    choiceRequired: choice,
    choiceSpecific: choice,
    parallelCalls:
      parameters.includes("parallel_tool_calls") ||
      (isRecord(metadata) && metadata.parallel_tool_calls === true),
  };
}

/**
 * Projects a discovered capability snapshot onto profile reasoning settings.
 * The result is marked as metadata so it prefills the profile without
 * claiming the verification that only a probe can provide.
 */
export function reasoningCapabilitiesFromSnapshot(
  snapshot: ModelCapabilitySnapshot | undefined,
): ReasoningCapabilitySettings | undefined {
  if (!snapshot) return undefined;
  const efforts = reasoningEffortCandidates(snapshot);
  if (efforts.length === 0 && snapshot.protocols.responses !== "supported") return undefined;
  return {
    source: "metadata",
    responses: snapshot.protocols.responses === "supported",
    continuation: snapshot.continuation === "supported",
    summary: snapshot.summary === "supported",
    efforts,
    ...(snapshot.reasoning.defaultEffort
      ? { defaultEffort: snapshot.reasoning.defaultEffort }
      : {}),
    checkedAt: snapshot.checkedAt,
  };
}

/** Returns the first advertised non-empty effort list, preserving provider order. */
export function extractReasoningEfforts(metadata: unknown): string[] {
  if (!isRecord(metadata)) return [];
  const reasoning = isRecord(metadata.reasoning) ? metadata.reasoning : undefined;
  const parameters = isRecord(metadata.parameters) ? metadata.parameters : undefined;
  const reasoningParameter =
    parameters && isRecord(parameters.reasoning_effort) ? parameters.reasoning_effort : undefined;
  const capabilities = isRecord(metadata.capabilities) ? metadata.capabilities : undefined;
  const capabilityReasoning =
    capabilities && isRecord(capabilities.reasoning) ? capabilities.reasoning : undefined;
  for (const candidate of [
    metadata.supported_reasoning_efforts,
    metadata.supported_efforts,
    reasoning?.supported_efforts,
    reasoning?.efforts,
    reasoningParameter?.enum,
    capabilityReasoning?.supported_efforts,
    capabilityReasoning?.efforts,
  ]) {
    const efforts = uniqueStrings(candidate);
    if (efforts.length > 0) return efforts;
  }
  return [];
}

function extractDefaultEffort(metadata: Record<string, unknown>): string | undefined {
  const reasoning = isRecord(metadata.reasoning) ? metadata.reasoning : undefined;
  const capabilities = isRecord(metadata.capabilities) ? metadata.capabilities : undefined;
  const capabilityReasoning =
    capabilities && isRecord(capabilities.reasoning) ? capabilities.reasoning : undefined;
  for (const candidate of [
    metadata.default_reasoning_effort,
    reasoning?.defaultEffort,
    reasoning?.default_effort,
    capabilityReasoning?.defaultEffort,
    capabilityReasoning?.default_effort,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function reasoningFormat(value: string): ReasoningResponseFormat | undefined {
  return [
    "reasoning_details",
    "reasoning",
    "reasoning_content",
    "thinking",
    "inline_tags",
    "responses_text",
    "responses_summary",
  ].includes(value)
    ? (value as ReasoningResponseFormat)
    : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function uniqueStrings(value: unknown): string[] {
  return [
    ...new Set(
      stringArray(value)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
