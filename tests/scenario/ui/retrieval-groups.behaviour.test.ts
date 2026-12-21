// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "obsidian";

import { DEFAULT_SETTINGS } from "@adapters/settings";
import { createTranslator } from "@adapters/i18n";
import { RetrievalSettingsSection } from "@apps/obsidian/ui/settings/RetrievalSettingsSection";
import { createContainer, resetDom } from "../../support/domHarness";

afterEach(() => {
  resetDom();
});

describe("retrieval groups", () => {
  it("shows every group with its rows at all times and offers no way to collapse one", () => {
    const host = createContainer();
    new RetrievalSettingsSection({
      app: new App(),
      t: createTranslator("en").t,
      settings: structuredClone(DEFAULT_SETTINGS),
      hasActiveChatModel: true,
      saveSettings: vi.fn(async () => {}),
      requestRedisplay: () => {},
    }).render(host);

    const headers = [...host.querySelectorAll(".attest-setting-group-header")];
    expect(headers.map((header) => header.textContent)).toEqual([
      "Obsidian graph",
      "Search and calculations",
      "Web",
    ]);
    expect(host.querySelector("button, [aria-expanded], [hidden]")).toBeNull();
    expect(host.textContent).toContain("Use linked notes");
    expect(host.textContent).toContain("Use web for freshness questions");
  });
});
