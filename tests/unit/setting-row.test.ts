// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { renderGroupHeader, renderSettingRow } from "@apps/obsidian/ui/settings/settingRow";
import { createContainer, installObsidianDomHelpers, resetDom } from "../support/domHarness";

const t = createTranslator("en").t;

describe("settings rows", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("shows the profile details and appends only the requested controls in order", () => {
    const host = createContainer();
    const { setting, rowEl } = renderSettingRow(host, {
      t,
      id: "server:s1",
      name: "Provider",
      badge: { label: "Default", title: "Default profile" },
      status: { kind: "warn", text: "Suspended", title: "Endpoint unavailable" },
      control: (row) => row.addButton((button) => button.setButtonText("Test")),
      menu: [{ title: "Delete", onClick: vi.fn() }],
      onEdit: vi.fn(),
    });

    expect(rowEl.dataset.attestRow).toBe("server:s1");
    expect(setting.nameEl.textContent).toContain("Provider");
    const badge = setting.nameEl.querySelector(".attest-setting-row__badge");
    expect(badge?.textContent).toBe("Default");
    expect(badge?.getAttribute("title")).toBe("Default profile");
    const status = setting.descEl.querySelector(".attest-setting-row__status");
    expect(status?.textContent).toBe("Suspended");
    expect(status?.getAttribute("title")).toBe("Endpoint unavailable");
    expect(status?.querySelector(".attest-status-dot.is-warn")).toBeTruthy();
    expect(
      Array.from(
        setting.controlEl.children,
        (el) => el.getAttribute("aria-label") ?? el.textContent,
      ),
    ).toEqual(["Test", "More actions for Provider", "Edit Provider"]);

    const plainRow = renderSettingRow(host, {
      t,
      name: "Standalone",
      desc: "Plain description",
      status: { kind: "ok", text: "Healthy" },
      menu: [],
    }).setting;
    expect(plainRow.descEl.textContent).toBe("Plain description");
    expect(plainRow.controlEl.children).toHaveLength(0);
  });

  it("shows the reason for a disabled destructive action and does not run it", () => {
    const onClick = vi.fn();
    const { setting } = renderSettingRow(createContainer(), {
      t,
      name: "Provider",
      menu: [
        { title: "Delete", disabled: true, disabledReason: "In use", destructive: true, onClick },
      ],
    });

    const more = setting.controlEl.querySelector<HTMLElement>(".clickable-icon")!;
    expect(more.tabIndex).toBe(0);
    expect(more.getAttribute("role")).toBe("button");
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    const item = document.body.querySelector<HTMLElement>(".menu-item")!;
    expect(item.textContent).toBe("Delete — In use");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.classList.contains("is-warning")).toBe(true);
    item.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("disables an unavailable group action", () => {
    const onClick = vi.fn();
    const header = renderGroupHeader(createContainer(), {
      title: "Servers",
      action: { label: "Add server", disabled: true, onClick },
    });

    const action = header.querySelector("button")!;
    expect(action.textContent).toBe("");
    expect(action.getAttribute("aria-label")).toBe("Add server");
    expect(action.getAttribute("data-icon")).toBe("plus");
    expect(action.disabled).toBe(true);
    action.click();
    expect(onClick).not.toHaveBeenCalled();
  });
});
