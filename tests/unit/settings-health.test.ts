import { describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { REQUIRED_INDEX_VERSION } from "@adapters/indexing";
import {
  DEFAULT_SETTINGS,
  type AttestSettings,
  type CapabilityVerificationState,
  type ChatModelProfile,
  type EmbeddingModelProfile,
  type ServerProfile,
} from "@adapters/settings";
import type { WebSourceIssue } from "@application/web";
import {
  settingsHealth,
  type SettingsHealthInput,
} from "@apps/obsidian/ui/settings/settingsHealth";
import { enrichmentState, indexProfile, indexingState } from "../support/indexProfileFixtures";

const t = createTranslator("en").t;
const now = "2026-12-19T10:00:00.000Z";

const server: ServerProfile = {
  id: "server",
  name: "Local server",
  apiFormat: "openai-compatible",
  baseUrl: "http://localhost:1234/v1",
  createdAt: now,
  updatedAt: now,
};

function chat(id: string, overrides: Partial<ChatModelProfile> = {}): ChatModelProfile {
  return {
    id,
    name: id,
    serverProfileId: "server",
    modelName: id,
    toolsEnabled: true,
    noteMutationAccess: false,
    reasoning: { mode: "off", summary: "off" },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const embedding: EmbeddingModelProfile = {
  id: "embed",
  name: "Embed",
  serverProfileId: "server",
  modelName: "embed",
  createdAt: now,
  updatedAt: now,
};

function health(patch: Partial<AttestSettings> = {}, overrides: Partial<SettingsHealthInput> = {}) {
  const verified: CapabilityVerificationState = {
    tools: "verified",
    agent: "verified",
    vision: "not-tested",
  };
  return settingsHealth(t, {
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      serverProfiles: [server],
      chatModelProfiles: [chat("chat")],
      embeddingModelProfiles: [embedding],
      indexProfiles: [],
      webSources: [{ sourceId: "duckduckgo", activation: "auto", credentials: {} }],
      ...patch,
    },
    capabilityOf: () => verified,
    indexStateOf: () => ({ indexing: indexingState(), enrichment: enrichmentState() }),
    getSourceIssue: () => undefined,
    locale: "en",
    nowMs: Date.parse(now),
    ...overrides,
  });
}

const capabilityByModel =
  (tools: Record<string, CapabilityVerificationState["tools"]>) => (profile: ChatModelProfile) =>
    ({
      tools: tools[profile.id] ?? "verified",
      agent: "not-tested",
      vision: "not-tested",
    }) as const;

describe("settingsHealth", () => {
  it("reports a healthy setup as all set and counts what is configured", () => {
    const result = health({
      indexProfiles: [
        indexProfile({
          id: "old",
          indexVersion: REQUIRED_INDEX_VERSION,
          lastIndexedAt: "2026-12-19T08:00:00.000Z",
        }),
        indexProfile({
          id: "new",
          indexVersion: REQUIRED_INDEX_VERSION,
          lastIndexedAt: "2026-12-19T09:00:00.000Z",
        }),
      ],
    });

    expect(result.issues).toEqual([]);
    expect(result.headline).toEqual({ kind: "ok", text: "All set" });
    expect(result.counts).toBe(
      "Servers: 1 · Chat models: 1 · Embedding models: 1 · Indexes: 2 · last indexed 1 hr. ago",
    );
  });

  it("asks to test untested models, puts failed ones first and ignores unverified ones", () => {
    const result = health(
      { chatModelProfiles: [chat("untested"), chat("failed"), chat("plain")] },
      {
        capabilityOf: capabilityByModel({
          untested: "not-tested",
          failed: "failed",
          plain: "not-verified",
        }),
      },
    );

    expect(
      result.issues.map(({ id, kind, actionLabel, action }) => [id, kind, actionLabel, action]),
    ).toEqual([
      ["chat:failed", "error", "Test", { kind: "test-model", profileId: "failed" }],
      ["chat:untested", "warn", "Test", { kind: "test-model", profileId: "untested" }],
    ]);
    expect(result.headline).toEqual({ kind: "error", text: "Needs attention: 2" });
    expect(result.issues[1]?.detail).toContain("Tools support: Not tested");
  });

  it("reveals the row of a suspended server or chat model", () => {
    const result = health({
      serverProfiles: [{ ...server, isSuspended: true, suspendedReason: "Key rejected" }],
      chatModelProfiles: [chat("chat", { isSuspended: true })],
    });

    expect(result.issues.map(({ title, detail, action }) => [title, detail, action])).toEqual([
      ["Local server", "Key rejected", { kind: "reveal", rowId: "server:server" }],
      ["chat", "Suspended", { kind: "reveal", rowId: "chat:chat" }],
    ]);
    expect(result.headline).toEqual({ kind: "warn", text: "Needs attention: 2" });
  });

  it("flags an enabled source with a rejected key and ignores a disabled one", () => {
    const issue: WebSourceIssue = { reason: "unauthorized", until: 0 };
    const enabled = health({}, { getSourceIssue: () => issue });
    const disabled = health(
      { webSources: [{ sourceId: "duckduckgo", activation: "off", credentials: {} }] },
      { getSourceIssue: () => issue },
    );

    expect(enabled.issues).toMatchObject([
      { id: "source:duckduckgo", kind: "error", action: { kind: "reveal", rowId: "web-sources" } },
    ]);
    expect(disabled.issues).toEqual([]);
  });

  it("lists a missing chat model first among warnings, only when a server exists", () => {
    const withServer = health({
      chatModelProfiles: [],
      embeddingModelProfiles: [{ ...embedding, isSuspended: true }],
    });
    const noServer = health({ serverProfiles: [], chatModelProfiles: [] });

    expect(withServer.issues.map(({ id, title, action }) => [id, title, action])).toEqual([
      ["no-chat-model", "No chat model", { kind: "reveal", rowId: "models" }],
      ["embedding:embed", "Embed", { kind: "reveal", rowId: "embedding:embed" }],
    ]);
    expect(noServer.issues).toEqual([]);
  });

  it("warns about a stale index and not about one that is running", () => {
    const profiles = ["stale", "running"].map((id) =>
      indexProfile({ id, indexVersion: REQUIRED_INDEX_VERSION }),
    );
    const result = health(
      { indexProfiles: profiles },
      {
        indexStateOf: (id) => ({
          indexing: indexingState(
            id === "running" ? { status: "indexing", isStale: true } : { isStale: true },
          ),
          enrichment: enrichmentState(),
        }),
      },
    );

    expect(result.issues).toMatchObject([
      { id: "index:stale", kind: "warn", action: { kind: "reveal", rowId: "index:stale" } },
    ]);
    expect(result.issues[0]!.detail).toContain("Stale index");
  });

  it("does not treat an unset default embedding profile as a problem", () => {
    const result = health({ activeEmbeddingModelProfileId: undefined });

    expect(result.issues).toEqual([]);
  });
});
