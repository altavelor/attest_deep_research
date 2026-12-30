import { describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import type { ServerProfile } from "@adapters/settings";
import { serverRowStatus } from "@apps/obsidian/ui/settings/rowStatus";

const t = createTranslator("en").t;
const profile: ServerProfile = {
  id: "server",
  name: "Provider",
  apiFormat: "openai-compatible",
  baseUrl: "https://example.test:8443/api/v1/",
  createdAt: "now",
  updatedAt: "now",
};

describe("server row status", () => {
  it("formats the endpoint and API format with a model count only when cached", () => {
    expect(serverRowStatus(t, profile, 0)).toEqual({
      kind: "ok",
      text: "example.test:8443/api/v1 · OpenAI-compatible · Models: 0",
    });
    expect(serverRowStatus(t, { ...profile, baseUrl: "Invalid URL" }, undefined)).toEqual({
      kind: "ok",
      text: "Invalid URL · OpenAI-compatible",
    });
  });

  it("shows the suspension warning in place of the endpoint", () => {
    const suspended = { ...profile, isSuspended: true };
    expect(
      serverRowStatus(t, { ...suspended, suspendedReason: "Endpoint unavailable" }, 5),
    ).toEqual({
      kind: "warn",
      text: "Endpoint unavailable",
    });
    expect(serverRowStatus(t, suspended, undefined)).toEqual({
      kind: "warn",
      text: "Suspended",
    });
  });
});
