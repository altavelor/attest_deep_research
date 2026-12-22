// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App as ObsidianApp } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { RollbackLastTurnModal } from "@apps/obsidian/ui/chat/RollbackLastTurnModal";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { App } from "../../support/obsidian";

beforeEach(installObsidianDomHelpers);
afterEach(resetDom);

it("lists what goes, focuses Cancel and confirms only through the Roll back button", () => {
  const onConfirm = vi.fn();
  const open = () => {
    const modal = new RollbackLastTurnModal(new App() as unknown as ObsidianApp, {
      t: createTranslator("en").t,
      direction: "ltr",
      preview: { question: "Why?", counts: { messages: 2, webPages: 0, subAgentSessions: 1 } },
      onConfirm,
    });
    modal.open();
    const button = (label: string) =>
      [...modal.contentEl.querySelectorAll<HTMLButtonElement>("button")].find(
        (candidate) => candidate.textContent === label,
      )!;
    return { modal, cancel: button("Cancel"), confirm: button("Roll back") };
  };

  const cancelled = open();
  expect([...document.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
    "Messages removed: 2",
    "Sub-agent sessions removed: 1",
  ]);
  expect(document.activeElement).toBe(cancelled.cancel);
  cancelled.cancel.click();
  cancelled.confirm.click();

  const escaped = open();
  escaped.modal.modalEl.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(document.querySelector("li")).toBeNull();
  expect(onConfirm).not.toHaveBeenCalled();

  const confirmed = open();
  confirmed.confirm.click();
  confirmed.confirm.click();
  expect(onConfirm).toHaveBeenCalledOnce();
});
