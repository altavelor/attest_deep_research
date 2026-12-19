// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, takeNotices } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";

import { DEFAULT_SETTINGS } from "@adapters/settings";
import type { AttestSettings } from "@adapters/settings";
import { createTranslator } from "@adapters/i18n";
import type { WebSourceActivation } from "@core/web";
import { WebSourcesSection } from "@apps/obsidian/ui/settings/WebSourcesSection";
import { WebSourceModal } from "@apps/obsidian/ui/settings/WebSourceModal";
import { findWebSourceDescriptor } from "@core/web";
import type { WebSourceProfile } from "@core/web";
import {
  installObsidianDomHelpers,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import { eventually } from "../../support/async";

const t = createTranslator("en").t;

function settingsWith(activation: WebSourceActivation): AttestSettings {
  return {
    ...DEFAULT_SETTINGS,
    webSources: [{ sourceId: "duckduckgo", activation, credentials: {} }],
  };
}

function render(settings: AttestSettings, save: () => Promise<void> = async () => {}) {
  const saveSettings = vi.fn(save);
  const requestRedisplay = vi.fn();
  const section = new WebSourcesSection({
    app: new App() as unknown as ObsidianApp,
    t,
    getSettings: () => settings,
    saveSettings,
    requestRedisplay,
    getSourceIssue: () => undefined,
    resetSourceIssue: () => {},
  });
  const container = document.createElement("div");
  section.render(container);
  return { container, saveSettings, requestRedisplay };
}

function activationOf(settings: AttestSettings): WebSourceActivation | undefined {
  return settings.webSources.find((profile) => profile.sourceId === "duckduckgo")?.activation;
}

function summaryRow(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>('[data-attest-row="web-sources"]')!;
}

function openManager(container: HTMLElement): HTMLElement {
  Array.from(summaryRow(container).querySelectorAll("button"))
    .find((button) => button.textContent === "Manage…")!
    .click();
  return document.body.querySelector<HTMLElement>(".attest-websources-manager")!;
}

function sourceRow(manager: HTMLElement, sourceId: string): HTMLElement {
  return manager.querySelector<HTMLElement>(`[data-attest-row="web-source:${sourceId}"]`)!;
}

describe("WebSourcesSection summary and manager", () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    useDomFakeTimers();
  });

  afterEach(() => {
    takeNotices();
    restoreDomTimers();
    resetDom();
    vi.restoreAllMocks();
  });

  it("counts every non-off source as enabled in the summary row", () => {
    const summary = (settings: AttestSettings) => {
      const row = summaryRow(render(settings).container);
      return [row.querySelector(".setting-item-name")?.textContent, row.textContent];
    };

    expect(summary(settingsWith("off"))[0]).toBe("0 of 20 enabled");
    expect(summary(settingsWith("off"))[1]).toContain("None enabled");
    expect(summary(settingsWith("auto"))[0]).toBe("1 of 20 enabled");
    expect(summary(settingsWith("always"))[1]).toContain("DuckDuckGo");
  });

  it("shows the activation as the dropdown value of a configured source", () => {
    for (const activation of ["off", "auto", "always"] as const) {
      const manager = openManager(render(settingsWith(activation)).container);
      const select = sourceRow(manager, "duckduckgo").querySelector("select")!;

      expect(select.value).toBe(activation);
      expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
        "Off",
        "Auto",
        "Always",
      ]);
      resetDom();
    }
  });

  it("offers Set up for a source without credentials and refreshes the summary on close", async () => {
    const settings = settingsWith("off");
    const { container, saveSettings, requestRedisplay } = render(settings);
    const manager = openManager(container);

    expect(sourceRow(manager, "brave").querySelector("select")).toBeNull();
    expect(sourceRow(manager, "brave").querySelector("button")?.textContent).toBe("Set up…");

    const select = sourceRow(manager, "duckduckgo").querySelector("select")!;
    select.value = "always";
    select.dispatchEvent(new Event("change"));
    await eventually(() => expect(activationOf(settings)).toBe("always"));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(requestRedisplay).not.toHaveBeenCalled();

    manager.parentElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(requestRedisplay).toHaveBeenCalledTimes(1);
  });
});

describe("WebSourceModal activation gating", () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    useDomFakeTimers();
  });

  afterEach(() => {
    restoreDomTimers();
    resetDom();
    vi.restoreAllMocks();
  });

  async function save(
    profile: WebSourceProfile,
    credentials: Record<string, string>,
  ): Promise<WebSourceProfile> {
    const descriptor = findWebSourceDescriptor("brave");
    expect(descriptor).toBeDefined();
    const saved: WebSourceProfile[] = [];
    const modal = new WebSourceModal(new App() as unknown as ObsidianApp, {
      t,
      descriptor: descriptor!,
      profile,
      onSave: async (next) => {
        saved.push(next);
      },
    });

    modal.onOpen();
    for (const [key, value] of Object.entries(credentials)) {
      (modal as unknown as { credentials: Record<string, string> }).credentials[key] = value;
    }
    await (modal as unknown as { save(): Promise<void> }).save();

    expect(saved).toHaveLength(1);
    return saved[0];
  }

  it("keeps the chosen activation once required credentials are present", async () => {
    const saved = await save(
      { sourceId: "brave", activation: "always", credentials: {} },
      { apiKey: "k" },
    );

    expect(saved).toMatchObject({ activation: "always", credentials: { apiKey: "k" } });
  });

  it("forces the source off when a required credential is missing", async () => {
    const saved = await save(
      { sourceId: "brave", activation: "always", credentials: { apiKey: "k" } },
      { apiKey: "" },
    );

    expect(saved.activation).toBe("off");
  });
});
