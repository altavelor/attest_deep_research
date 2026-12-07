import { describe, expect, it } from "vitest";

import { runSettingsSnapshot, settingsValues } from "@core/chat/diagnosticsSettings";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { MAX_SETTING_VALUE_CHARS } from "@core/diagnosticsSettingsTypes";

const base: SavedChatSettings = { chatModelProfileId: "model-1", searchMode: "indexOnly" };

describe("settingsValues", () => {
  it("resolves unset values to the defaults a run would use and omits an unset index", () => {
    const values = settingsValues(base);

    expect(values).toEqual({
      chatModelProfileId: "model-1",
      searchMode: "indexOnly",
      contextMode: "include",
      researchMode: "instant",
      researchDepth: "balanced",
      thinkingLevel: "balanced",
    });
    expect(values).not.toHaveProperty("indexProfileId");
  });

  it("joins the depth binding and the plan mode with their research id", () => {
    const values = settingsValues({
      ...base,
      indexProfileId: "index-1",
      researchDepthBinding: { researchId: "r1", preset: "thorough" },
      researchPlanMode: { researchId: "r1", mode: "propose" },
    });

    expect(values).toMatchObject({
      indexProfileId: "index-1",
      researchDepthBinding: "r1:thorough",
      researchPlanMode: "r1:propose",
    });
  });

  it("cuts a value at the stored cap and adds the run mode to a snapshot", () => {
    const long = "x".repeat(MAX_SETTING_VALUE_CHARS + 80);

    const snapshot = runSettingsSnapshot({ ...base, chatModelProfileId: long }, "thinking");

    expect(snapshot.chatModelProfileId).toBe("x".repeat(MAX_SETTING_VALUE_CHARS));
    expect(snapshot.runMode).toBe("thinking");
  });
});
