// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "obsidian";

import { DEFAULT_SETTINGS, type AttestSettings } from "@adapters/settings";
import { createTranslator } from "@adapters/i18n";
import { WebSourceHealthTracker } from "@application/web";
import { RetrievalSettingsSection } from "@apps/obsidian/ui/settings/RetrievalSettingsSection";
import { createContainer, resetDom } from "../../support/domHarness";
import { eventually } from "../../support/async";

const NAMES = ["External sources index model", "Size limit per chat", "Size limit for all chats"];

function render(change: (settings: AttestSettings) => void = () => {}) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.embeddingModelProfiles = [
    {
      id: "small",
      name: "Small embeddings",
      serverProfileId: "server",
      modelName: "small",
      createdAt: "",
      updatedAt: "",
    },
  ];
  change(settings);
  const saveSettings = vi.fn(async () => {});
  const host = createContainer();
  new RetrievalSettingsSection({
    app: new App(),
    t: createTranslator("en").t,
    settings,
    webSourceHealth: new WebSourceHealthTracker(),
    hasActiveChatModel: true,
    saveSettings,
    requestRedisplay: () => {},
    webIndexUsedBytes: async () => 12_300_000,
  }).render(host);
  const row = (name: string) =>
    [...host.querySelectorAll<HTMLElement>(".setting-item")].find(
      (item) => item.querySelector(".setting-item-name")?.textContent === name,
    )!;
  const control = (name: string) =>
    row(name).querySelector<HTMLInputElement | HTMLSelectElement>("select, input")!;
  return { host, settings, saveSettings, row, control };
}

afterEach(() => {
  resetDom();
});

describe("web index settings", () => {
  it("shows limits and usage before the sources and saves the chosen model and size", async () => {
    const { host, settings, saveSettings, row, control } = render();
    const names = [...host.querySelectorAll(".setting-item-name")].map((name) => name.textContent);
    expect(names.indexOf("Use the external sources index")).toBeGreaterThan(names.indexOf("Web"));
    const sources = [...host.querySelectorAll("h3")].find(
      (heading) => heading.textContent === "External sources",
    )!;
    expect(
      row("Size limit for all chats").compareDocumentPosition(sources) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await eventually(() =>
      expect(row("Size limit for all chats").textContent).toContain("Used now: 12.3 MB."),
    );

    const slider = control("Size limit per chat") as HTMLInputElement;
    expect(row("Size limit per chat").textContent).toContain("50 MB");
    slider.value = "120";
    slider.dispatchEvent(new Event("input"));
    expect(row("Size limit per chat").textContent).toContain("120 MB");
    slider.dispatchEvent(new Event("change"));
    const model = control("External sources index model");
    model.value = "embedding:small";
    model.dispatchEvent(new Event("change"));

    expect(settings.webIndex).toMatchObject({
      chatLimitMb: 120,
      model: "embedding",
      embeddingModelProfileId: "small",
    });
    expect(saveSettings).toHaveBeenCalledTimes(2);
  });

  it("saves and clears the page reading model and says why a chosen one cannot be used", async () => {
    const reader = {
      id: "fast",
      name: "Fast chat",
      serverProfileId: "server",
      modelName: "fast",
      createdAt: "",
      updatedAt: "",
    };
    const { settings, saveSettings, control } = render((current) => {
      current.chatModelProfiles = [{ ...reader } as AttestSettings["chatModelProfiles"][number]];
    });
    const select = control("Page reading model") as HTMLSelectElement;
    expect(select.value).toBe("");

    select.value = "fast";
    select.dispatchEvent(new Event("change"));
    await eventually(() => expect(settings.pageReaderModelProfileId).toBe("fast"));
    select.value = "";
    select.dispatchEvent(new Event("change"));
    await eventually(() => expect(settings).not.toHaveProperty("pageReaderModelProfileId"));
    expect(saveSettings).toHaveBeenCalledTimes(2);
    resetDom();

    const gone = render((current) => {
      current.pageReaderModelProfileId = "removed";
    });
    expect(gone.row("Page reading model").querySelector('[role="alert"]')?.textContent).toBe(
      "The chosen page reading model was deleted. The chat model reads pages.",
    );
    expect(gone.control("Page reading model").value).toBe("removed");
  });

  it("disables the other settings when off and says why a chosen profile cannot be used", () => {
    const off = render((settings) => {
      settings.webIndex.enabled = false;
    });
    expect(NAMES.map((name) => off.control(name).disabled)).toEqual([true, true, true]);
    resetDom();

    const gone = render((settings) => {
      settings.webIndex.model = "embedding";
      settings.webIndex.embeddingModelProfileId = "removed";
    });
    expect(NAMES.map((name) => gone.control(name).disabled)).toEqual([false, false, false]);
    expect(
      gone.row("External sources index model").querySelector('[role="alert"]')?.textContent,
    ).toBe("The chosen embedding model profile was deleted. Pages are read directly.");
    expect(gone.control("External sources index model").value).toBe("embedding:removed");
  });
});
