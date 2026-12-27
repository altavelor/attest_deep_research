// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "../support/obsidian";

import { createTranslator } from "@adapters/i18n";
import { renderVaultPicker } from "@apps/obsidian/ui/chat/context/VaultPickerView";
import type { TFile as ObsidianTFile } from "obsidian";
import { installObsidianDomHelpers, resetDom } from "../support/domHarness";

const t = createTranslator("en").t;

function file(path: string): ObsidianTFile {
  return Object.assign(new TFile(path), {
    path,
    name: path.split("/").at(-1)!,
  }) as unknown as ObsidianTFile;
}

function item(container: HTMLElement, label: string): HTMLInputElement {
  const row = Array.from(container.querySelectorAll("label")).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  expect(row).toBeDefined();
  return row!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
}

function render(selectedPaths: string[]) {
  const container = document.body.createDiv();
  const onChange = vi.fn();
  const picker = renderVaultPicker(container, {
    files: [file("Notes/first.md"), file("Notes/Nested/second.pdf"), file("readme.md")],
    selectedPaths,
    t,
    onChange,
  });
  return { container, picker, onChange };
}

describe("renderVaultPicker", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("replaces selected descendants with a folder attachment and disables covered files", () => {
    const { container, picker, onChange } = render(["Notes/first.md"]);
    const toggle = container.querySelector(".attest-context-picker__toggle")!;
    expect(toggle.classList.contains("clickable-icon")).toBe(true);

    const notes = item(container, "Notes");
    expect(notes.checked).toBe(false);
    notes.checked = true;
    notes.dispatchEvent(new Event("change"));

    expect(item(container, "first.md")).toMatchObject({ checked: true, disabled: true });
    expect(picker.selectedPaths()).toEqual(["Notes/"]);
    expect(onChange).toHaveBeenLastCalledWith(["Notes/"]);
  });

  it("filters paths and returns a file-level selection when no folder covers it", () => {
    const { container, picker } = render([]);

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = "second";
    search.dispatchEvent(new Event("input"));
    expect(container.textContent).toContain("Notes/Nested/second.pdf");
    const second = item(container, "Notes/Nested/second.pdf");
    second.checked = true;
    second.dispatchEvent(new Event("change"));

    expect(picker.selectedPaths()).toEqual(["Notes/Nested/second.pdf"]);
  });
});
