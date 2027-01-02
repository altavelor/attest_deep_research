// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { App } from "obsidian";
import { REQUIRED_INDEX_VERSION, type IndexProfile } from "@adapters/indexing";
import { DEFAULT_SETTINGS, MAX_INDEX_PROFILE_COUNT } from "@adapters/settings";
import type { AttestSettings } from "@adapters/settings";
import type AttestPlugin from "@apps/obsidian/main";
import { createTranslator } from "@adapters/i18n";
import { IndexProfilesSection } from "@apps/obsidian/ui/settings/IndexProfilesSection";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";

import { enrichmentState, indexProfile, indexingState } from "../../support/indexProfileFixtures";
import { takeNotices } from "../../support/obsidian";
import { eventually, settle } from "../../support/async";

function createPlugin(settings: AttestSettings): AttestPlugin {
  return {
    settings,
    translate: createTranslator("en").t,
    getTranslator: () => createTranslator("en"),
    indexing: {
      getBusyProfileId: () => undefined,
      getState: () => indexingState(),
      subscribeAll: () => () => {},
      remove: async () => {},
    },
    enrichment: {
      getState: () => enrichmentState(),

      subscribeAll: () => () => {},
    },
    saveSettings: async () => {},
    loadIndexReport: async () => {
      throw new Error("Report unavailable");
    },
  } as unknown as AttestPlugin;
}

function render(settings: AttestSettings): {
  container: HTMLElement;
  section: IndexProfilesSection;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const section = new IndexProfilesSection({} as unknown as App, createPlugin(settings), () => {});
  section.render(container);
  return { container, section };
}

function rows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-attest-row^="index:"]'));
}

function settingsWith(profiles: IndexProfile[], defaultIndexProfileId: string): AttestSettings {
  return {
    ...DEFAULT_SETTINGS,
    indexProfiles: profiles,
    newChatDefaults: { ...DEFAULT_SETTINGS.newChatDefaults, indexProfileId: defaultIndexProfileId },
    embeddingModelProfiles: [],
    chatModelProfiles: [],
    serverProfiles: [],
  };
}

describe("index profiles section rendering", () => {
  beforeEach(() => {
    installObsidianDomHelpers();
  });

  afterEach(() => {
    resetDom();
    document.body.innerHTML = "";
  });

  it("renders no default badge or default action for an indexed profile", () => {
    const { container, section } = render(
      settingsWith(
        [
          indexProfile({
            id: "a",
            name: "Alpha",
            lastIndexedAt: "2026-01-02T00:00:00.000Z",
            indexVersion: REQUIRED_INDEX_VERSION,
          }),
        ],
        "does-not-exist",
      ),
    );

    const [row] = rows(container);
    expect(rows(container)).toHaveLength(1);
    expect(row.querySelector(".attest-status-dot")?.classList).toContain("is-ok");
    expect(row.querySelector(".attest-setting-row__badge")).toBeNull();
    const update = row.querySelector<HTMLElement>('[aria-label="Update index"]');
    expect(update?.getAttribute("data-icon")).toBe("refresh-cw");
    row.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click();
    expect(document.querySelector('.menu-item[data-icon="refresh-cw"]')).toBeNull();
    expect(row.querySelector('button[aria-label="Set as default index"]')).toBeNull();
    section.dispose();
  });

  it("renders a suspended profile with its reason and blocks the run action", () => {
    const { container, section } = render(
      settingsWith(
        [
          indexProfile({
            id: "a",
            name: "Alpha",
            isSuspended: true,
            suspendedReason: "Select an embedding model profile.",
            lastIndexedAt: "2026-01-02T00:00:00.000Z",
            indexVersion: REQUIRED_INDEX_VERSION,
          }),
        ],
        "a",
      ),
    );

    const [row] = rows(container);
    const status = row.querySelector(".attest-setting-row__status");
    expect(status?.textContent).toContain("Suspended ·");
    expect(status?.querySelector(".attest-status-dot")?.classList).toContain("is-warn");
    expect(status?.getAttribute("title")).toBe("Select an embedding model profile.");
    const update = row.querySelector<HTMLElement>('[aria-label="Update index"]');
    expect(update?.getAttribute("aria-disabled")).toBe("true");
    section.dispose();
  });

  it("offers Start and reports report-loading failures from the actions menu", async () => {
    const { container, section } = render(
      settingsWith([indexProfile({ id: "a", name: "Alpha" })], "other"),
    );

    const [row] = rows(container);
    const controls = row.querySelector(".setting-item-control")!.children;
    expect(Array.from(controls, (control) => control.getAttribute("aria-label"))).toEqual([
      "Start indexing",
      "More actions for Alpha",
      "Edit Alpha",
    ]);
    expect(controls[0]!.getAttribute("data-icon")).toBe("play");
    (controls[1] as HTMLElement).click();
    const items = document.querySelectorAll<HTMLElement>(".menu-item");
    expect(Array.from(items, (item) => item.textContent)).toEqual(["Show report", "Delete"]);
    expect(items[1]?.classList).toContain("is-warning");
    items[0]!.click();
    await settle();
    expect(takeNotices().map(({ message }) => message)).toContain("Report unavailable");
    section.dispose();
  });

  it("deletes a profile from the actions menu and saves the remaining list", async () => {
    const settings = settingsWith([indexProfile({ id: "a", name: "Alpha" })], "other");
    const plugin = createPlugin(settings);
    const saveSettings = vi.spyOn(plugin, "saveSettings");
    const remove = vi.spyOn(plugin.indexing, "remove");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const section = new IndexProfilesSection({} as unknown as App, plugin, () => {});
    section.render(container);

    container.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click();
    Array.from(document.querySelectorAll<HTMLElement>(".menu-item"))
      .find((item) => item.textContent === "Delete")!
      .click();

    await eventually(() => expect(settings.indexProfiles).toEqual([]));
    expect(remove).toHaveBeenCalledWith("a");
    expect(saveSettings).toHaveBeenCalledTimes(1);
    section.dispose();
  });

  it("shows Add index in an empty group and disables it at the limit", () => {
    const settings = settingsWith([], "a");
    const { container, section } = render(settings);

    expect(rows(container)).toHaveLength(0);
    expect(container.querySelector(".setting-item-heading")?.textContent).toContain("Indexing");
    const addButton = () =>
      container.querySelector<HTMLButtonElement>(".attest-setting-group-header button")!;
    expect(addButton().textContent).toBe("");
    expect(addButton().getAttribute("aria-label")).toBe("Add index");
    expect(addButton().getAttribute("data-icon")).toBe("plus");
    expect(addButton().disabled).toBe(false);
    addButton().click();
    expect(takeNotices().map(({ message }) => message)).toContain(
      "Create an active embedding model before adding an index.",
    );

    settings.indexProfiles = Array.from({ length: MAX_INDEX_PROFILE_COUNT }, (_, i) =>
      indexProfile({ id: String(i), name: String(i) }),
    );
    container.empty();
    section.render(container, { heading: false });
    expect(container.querySelector(".setting-item-heading")).toBeNull();
    expect(addButton().disabled).toBe(true);
    section.dispose();
  });

  it("never marks a profile as the default index", () => {
    const { container, section } = render(
      settingsWith(
        [
          indexProfile({
            id: "a",
            name: "Alpha",
            lastIndexedAt: "2026-01-02T00:00:00.000Z",
            indexVersion: REQUIRED_INDEX_VERSION,
          }),
          indexProfile({
            id: "b",
            name: "Beta",
            lastIndexedAt: "2026-01-02T00:00:00.000Z",
            indexVersion: REQUIRED_INDEX_VERSION,
          }),
        ],
        "b",
      ),
    );

    for (const row of rows(container)) {
      expect(row.querySelector(".attest-status-dot")?.classList).toContain("is-ok");
      expect(row.querySelector(".attest-setting-row__badge")).toBeNull();
    }
    section.dispose();
  });

  it("updates progress in place, blocks pending actions, and stops responding after disposal", () => {
    const settings = settingsWith([indexProfile({ id: "a", name: "Alpha" })], "a");
    const pause = vi.fn();
    const resume = vi.fn(async () => {});
    const cancel = vi.fn();
    const redisplay = vi.fn();
    const plugin = createPlugin(settings);
    let indexing = indexingState({ status: "indexing", scannedFiles: 4, totalFiles: 6 });
    let enrichment = enrichmentState();
    const indexingListeners = new Set<() => void>();
    const enrichmentListeners = new Set<() => void>();
    const mutablePlugin = plugin as unknown as { indexing: unknown; enrichment: unknown };
    mutablePlugin.indexing = {
      getBusyProfileId: () => "a",
      getState: () => indexing,
      subscribeAll: (listener: () => void) => {
        indexingListeners.add(listener);
        return () => indexingListeners.delete(listener);
      },
      pause,
      resume,
    };
    mutablePlugin.enrichment = {
      getState: () => enrichment,
      subscribeAll: (listener: () => void) => {
        enrichmentListeners.add(listener);
        return () => enrichmentListeners.delete(listener);
      },
      cancel,
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const section = new IndexProfilesSection({} as App, plugin, redisplay);
    const button = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const status = () => container.querySelector(".attest-setting-row__status")!.textContent;
    section.render(container);
    const group = container.querySelector(".attest-setting-group-header");
    expect(status()).toContain("4/6 files");
    expect(button("Pause indexing").getAttribute("data-icon")).toBe("pause");
    container.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click();
    const earlierDelete = document.querySelectorAll<HTMLElement>(".menu-item")[1]!;
    button("Pause indexing").click();
    expect(pause).toHaveBeenCalledWith("a");

    indexing = { ...indexing, status: "paused", activeOperation: "indexing" };
    indexingListeners.forEach((listener) => listener());
    expect(status()).toContain("Pausing");
    expect(button("Continue indexing").disabled).toBe(true);
    earlierDelete.click();
    expect(settings.indexProfiles).toHaveLength(1);
    container.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click();
    expect(
      Array.from(document.querySelectorAll(".menu:last-child .menu-item"), (item) =>
        item.getAttribute("aria-disabled"),
      ),
    ).toEqual(["true", "true"]);
    const edit = container.querySelector<HTMLElement>('[aria-label="Edit Alpha"]')!;
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit.tabIndex).toBe(-1);
    const editClick = vi.fn();
    edit.addEventListener("click", editClick);
    edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(editClick).not.toHaveBeenCalled();

    indexing = { ...indexing, activeOperation: undefined };
    indexingListeners.forEach((listener) => listener());
    expect(button("Continue indexing").getAttribute("data-icon")).toBe("play");
    button("Continue indexing").click();
    expect(resume).toHaveBeenCalledWith("a");
    expect(redisplay).not.toHaveBeenCalled();
    expect(container.querySelector(".attest-setting-group-header")).toBe(group);

    enrichment = enrichmentState({ status: "running" });
    enrichmentListeners.forEach((listener) => listener());
    button("Stop metadata extraction").click();
    expect(cancel).toHaveBeenCalledWith("a");
    expect(redisplay).toHaveBeenCalledOnce();
    enrichmentListeners.forEach((listener) => listener());
    expect(button("Stop metadata extraction").disabled).toBe(true);
    enrichment = enrichmentState();
    enrichmentListeners.forEach((listener) => listener());
    expect(button("Continue indexing").disabled).toBe(false);
    section.dispose();
    expect(indexingListeners.size + enrichmentListeners.size).toBe(0);
  });
});
