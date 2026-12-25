import { describe, expect, it } from "vitest";
import { createTranslator } from "@adapters/i18n";
import type { CapabilityVerificationState, ChatModelProfile } from "@adapters/settings";
import { chatModelRowStatus } from "@apps/obsidian/ui/settings/rowStatus";

const t = createTranslator("en").t;
const profile: ChatModelProfile = {
  id: "chat",
  name: "Chat",
  serverProfileId: "server",
  modelName: "model",
  toolsEnabled: false,
  noteMutationAccess: false,
  reasoning: { mode: "off", summary: "off" },
  createdAt: "now",
  updatedAt: "now",
};

describe("chatModelRowStatus", () => {
  it("prioritizes suspension and shows progress or server details for testing and supported tools", () => {
    const input = {
      profile: {
        ...profile,
        capabilities: {
          chat: true,
          embeddings: false,
          tools: true,
          vision: { formatDefault: false, probe: true },
          detectionSource: "metadata",
        },
      },
      serverName: "Local server",
    } satisfies { profile: ChatModelProfile; serverName: string };
    const testing: CapabilityVerificationState = {
      tools: "testing",
      agent: "not-tested",
      vision: "verified",
    };

    expect(
      chatModelRowStatus(t, {
        ...input,
        profile: { ...input.profile, isSuspended: true, suspendedReason: "Server unavailable" },
        capability: testing,
      }),
    ).toEqual({ kind: "warn", text: "Server unavailable" });
    expect(chatModelRowStatus(t, { ...input, capability: testing })).toEqual({
      kind: "off",
      text: "Testing capabilities… · Tools · Vision · Local server",
      animated: true,
    });
    for (const tools of ["verified", "advertised"] as const) {
      expect(
        chatModelRowStatus(t, {
          ...input,
          capability: { tools, agent: "failed", vision: "verified" },
        }),
      ).toEqual({
        kind: "ok",
        text: "Tools · Vision · Local server",
      });
    }
  });

  it("describes untested and failed probes on the row and in the tooltip", () => {
    const input = { profile, serverName: "Local server" };
    for (const [tools, kind, phase] of [
      ["not-tested", "warn", "Not tested"],
      ["failed", "error", "Failed"],
    ] as const) {
      const line = `Tools support: ${phase} · Agent mode support: Verified · Vision support: Not tested`;
      expect(
        chatModelRowStatus(t, {
          ...input,
          capability: { tools, agent: "verified", vision: "not-tested" },
        }),
      ).toEqual({ kind, text: `Instant · ${line}`, title: line });
    }
  });

  it("shows completed probes without tools as off independently of the saved tools toggle", () => {
    const capability: CapabilityVerificationState = {
      tools: "not-verified",
      agent: "not-tested",
      vision: "not-tested",
    };
    const line =
      "Tools support: Not verified · Agent mode support: Not tested · Vision support: Not tested";
    for (const toolsEnabled of [false, true]) {
      expect(
        chatModelRowStatus(t, {
          profile: { ...profile, toolsEnabled },
          serverName: undefined,
          capability,
        }),
      ).toEqual({ kind: "off", text: `Instant · ${line}`, title: line });
    }
  });
});
