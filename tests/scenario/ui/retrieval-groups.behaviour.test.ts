// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "obsidian";

import { DEFAULT_SETTINGS } from "@adapters/settings";
import { createTranslator } from "@adapters/i18n";
import { WebSourceHealthTracker } from "@application/web";
import { RetrievalSettingsSection } from "@apps/obsidian/ui/settings/RetrievalSettingsSection";
import { createContainer, resetDom } from "../../support/domHarness";

function render(host: HTMLElement, groupState?: Map<string, boolean>) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const saveSettings = vi.fn(async () => {});
  new RetrievalSettingsSection({
    app: new App(),
    t: createTranslator("en").t,
    settings,
    webSourceHealth: new WebSourceHealthTracker(),
    hasActiveChatModel: true,
    saveSettings,
    requestRedisplay: () => {},
    groupState: groupState && {
      isOpen: (id, fallback) => groupState.get(id) ?? fallback,
      setOpen: (id, open) => void groupState.set(id, open),
    },
  }).render(host);
  const toggle = (title: string) =>
    [...host.querySelectorAll<HTMLButtonElement>(".attest-setting-group-header button")].find(
      (button) => button.textContent?.startsWith(title),
    )!;
  return { settings, saveSettings, toggle };
}

afterEach(() => {
  resetDom();
});

describe("retrieval groups", () => {
  it("opens a closed group with its button, hides its content, and keeps it open after a re-render", () => {
    const state = new Map<string, boolean>();
    const first = render(createContainer(), state);
    const graph = first.toggle("Obsidian graph");
    const content = host(graph);
    expect(graph.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);
    expect(graph.textContent).toContain("Linked notes on · backlinks on · depth 1");
    expect(first.toggle("Web").getAttribute("aria-expanded")).toBe("true");

    graph.click();
    expect(graph.getAttribute("aria-expanded")).toBe("true");
    expect(content.hidden).toBe(false);
    expect(graph.textContent).not.toContain("Linked notes on");
    resetDom();

    const again = render(createContainer(), state);
    expect(again.toggle("Obsidian graph").getAttribute("aria-expanded")).toBe("true");
    expect(again.toggle("Search and calculations").getAttribute("aria-expanded")).toBe("false");
  });

  it("restores the stored size limit when the entry is not a number", () => {
    const { settings, saveSettings } = render(createContainer());
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Size limit per chat"]',
    )!;
    expect(input.type).toBe("number");
    input.value = "";
    input.dispatchEvent(new Event("change"));
    expect(input.value).toBe("50");
    expect(settings.webIndex.chatLimitMb).toBe(50);
    expect(saveSettings).not.toHaveBeenCalled();
  });
});

function host(button: HTMLElement): HTMLElement {
  return document.getElementById(button.getAttribute("aria-controls")!)!;
}
