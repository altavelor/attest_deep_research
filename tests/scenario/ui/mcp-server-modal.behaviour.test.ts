// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../support/obsidian";
import type { App as ObsidianApp } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import {
  MCP_USAGE_CHARS,
  McpError,
  readMcpCatalogSnapshot,
  readMcpServerProfiles,
  type McpCatalogSnapshot,
  type McpServerProfile,
} from "@core/mcp";
import { McpServerProfileModal } from "@apps/obsidian/ui/settings/mcp/McpServerProfileModal";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { eventually, settle } from "../../support/async";

const t = createTranslator("en").t;

function catalog(tools: string[]): McpCatalogSnapshot {
  return readMcpCatalogSnapshot({
    protocolVersion: "2025-11-25",
    serverInfo: { name: "tracker", version: "2.3.1" },
    supports: { tools: true, prompts: true, resources: true },
    tools: tools.map((name) => ({
      name,
      annotations: { destructiveHint: name === "delete_issue" },
    })),
    prompts: [{ name: "triage_bug" }],
    resources: [{ uri: "tracker://docs/labels.md", name: "labels" }],
    checkedAt: "2026-01-01T00:00:00.000Z",
  })!;
}

function stored(extra: Record<string, unknown> = {}): McpServerProfile {
  return readMcpServerProfiles([
    {
      id: "mcp-a",
      name: "Tracker",
      transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
      ...extra,
    },
  ])[0];
}

function deferredClient() {
  const calls: Array<{
    signal: AbortSignal;
    resolve(value: McpCatalogSnapshot): void;
    reject(error: unknown): void;
  }> = [];
  const inspect = vi.fn(
    (_profile: McpServerProfile, signal: AbortSignal) =>
      new Promise<McpCatalogSnapshot>((resolve, reject) => calls.push({ signal, resolve, reject })),
  );
  return { inspect, calls };
}

function openModal(
  profile: McpServerProfile | undefined,
  client = deferredClient(),
  getStoredProfile?: () => McpServerProfile,
) {
  const onSave = vi.fn(async (_saved: McpServerProfile) => {});
  const modal = new McpServerProfileModal(new App() as unknown as ObsidianApp, {
    t,
    desktop: true,
    profile,
    profiles: profile ? [profile] : [],
    client,
    ...(getStoredProfile ? { getStoredProfile } : {}),
    onSave,
  });
  modal.open();
  const root = modal.containerEl;
  const button = (text: string) =>
    Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
      (candidate) => candidate.textContent === text,
    )!;
  const typeUrl = (value: string) => {
    const url = root.querySelector<HTMLInputElement>('input[type="text"][inputmode="url"]')!;
    url.value = value;
    url.dispatchEvent(new Event("input"));
  };
  const save = () => root.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
  return { modal, root, client, onSave, button, save, typeUrl };
}

describe("MCP server window catalog", () => {
  beforeEach(() => installObsidianDomHelpers());
  afterEach(() => {
    resetDom();
    vi.restoreAllMocks();
  });

  it("checks the draft, denies one tool and saves the catalog with the denial", async () => {
    const view = openModal(stored());
    expect(view.root.textContent).toContain("Check the connection to see the tools");

    view.button("Check connection").click();
    view.button("Cancel").click();
    expect(view.client.calls[0].signal.aborted).toBe(true);
    view.button("Check connection").click();
    view.client.calls[1].resolve(catalog(["search_issues", "delete_issue"]));
    await eventually(() =>
      expect(
        Array.from(view.root.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent),
      ).toEqual(["Tools · 2 of 2", "Skills · 1 of 1", "Resources · 1 of 1"]),
    );
    view.root
      .querySelector<HTMLButtonElement>('[aria-label="Available to the model: delete_issue"]')!
      .click();
    expect(view.root.querySelector('[role="tab"]')!.textContent).toBe("Tools · 1 of 2");
    view.root.querySelectorAll<HTMLElement>('[role="tab"]')[1]!.click();
    expect(view.root.querySelector(".attest-mcp-catalog__hint")!.textContent).toContain(
      "service tool mcp_tracker_use_skill",
    );
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    const saved = view.onSave.mock.calls[0][0];
    expect(saved.modelAccess.deniedTools).toEqual(["delete_issue"]);
    expect(saved.catalog?.tools.map((tool) => tool.name)).toEqual([
      "search_issues",
      "delete_issue",
    ]);
    expect(saved.catalogStale).toBeUndefined();
  });

  it("opens the parameters of a tool on a click on its card but not on its switch", () => {
    const snapshot = catalog(["search_issues"]);
    snapshot.tools[0].description = "Finds issues.";
    snapshot.tools[0].inputSchema = {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    };
    const view = openModal(stored({ catalog: snapshot }));
    const card = view.root.querySelector<HTMLElement>(".attest-mcp-catalog__row")!;
    const expander = card.querySelector("[aria-expanded]")!;
    expect(card.textContent).toContain("Parameters (1)");
    expect(expander.getAttribute("tabindex")).toBe("0");
    card.querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    expect([expander.getAttribute("aria-expanded"), card.querySelector("table")]).toEqual([
      "false",
      null,
    ]);
    card.click();
    expect(expander.getAttribute("aria-expanded")).toBe("true");
    expect(card.querySelector("table")!.textContent).toContain("query *");
    expander.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    expect(card.querySelector("table")).toBeNull();
    expander.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(card.querySelector("table")).not.toBeNull();

    const selection = document.getSelection()!;
    const text = card.querySelector(".attest-mcp-catalog__desc")!.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(text);
    selection.removeAllRanges();
    selection.addRange(range);
    card.click();
    expect(card.querySelector("table")).not.toBeNull();
    range.collapse(true);
    card.click();
    expect(card.querySelector("table")).toBeNull();
    selection.removeAllRanges();
  });

  it("saves the chosen role with the usage text and shows both when reopened", async () => {
    const view = openModal(stored());
    const fields = (root: HTMLElement) => {
      const select = root
        .querySelector<HTMLOptionElement>('option[value="web-search"]')!
        .closest("select")!;
      return {
        select,
        description: select.closest(".setting-item")!.querySelector(".setting-item-description")!,
        usage: root.querySelector<HTMLTextAreaElement>('textarea[aria-label="How to use"]')!,
      };
    };
    const first = fields(view.root);
    expect(first.description.textContent).toContain("not cited");
    first.select.value = "web-search";
    first.select.dispatchEvent(new Event("change"));
    expect(first.description.textContent).toContain("searches the internet");
    expect(first.usage.maxLength).toBe(MCP_USAGE_CHARS);
    first.usage.value = "Open the search page first.";
    first.usage.dispatchEvent(new Event("input"));
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    const saved = view.onSave.mock.calls[0][0];
    expect(saved).toMatchObject({ role: "web-search", usage: "Open the search page first." });
    const reopened = fields(openModal(saved).root);
    expect(reopened.select.value).toBe("web-search");
    expect(reopened.usage.value).toBe("Open the search page first.");
  });

  it("offers the consent to embed results for a search or database role, on for search and off for database", async () => {
    const view = openModal(stored());
    const select = view.root
      .querySelector<HTMLOptionElement>('option[value="web-search"]')!
      .closest("select")!;
    const consent = () =>
      view.root.querySelector<HTMLInputElement>(
        'input[aria-label="Search saved results by meaning"]',
      )!;
    const choose = (role: string) => {
      select.value = role;
      select.dispatchEvent(new Event("change"));
    };
    expect(consent().closest(".setting-item")!.hasAttribute("hidden")).toBe(true);
    choose("web-search");
    expect(consent().closest(".setting-item")!.hasAttribute("hidden")).toBe(false);
    expect(consent().checked).toBe(true);
    choose("database");
    expect(consent().closest(".setting-item")!.hasAttribute("hidden")).toBe(false);
    expect(consent().checked).toBe(false);
    consent().checked = true;
    consent().dispatchEvent(new Event("click"));
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    expect(view.onSave.mock.calls[0][0]).toMatchObject({ role: "database", embedResults: true });
  });

  it("drops a check answer after the window closes or the URL changes", async () => {
    const profile = stored();
    const view = openModal(profile);
    view.button("Check connection").click();
    const call = view.client.calls[0];

    view.modal.close();
    expect(call.signal.aborted).toBe(true);
    call.resolve(catalog(["search_issues"]));
    await settle();

    expect(view.root.textContent).toBe("");
    expect(view.onSave).not.toHaveBeenCalled();
    expect(profile.catalog).toBeUndefined();

    const edited = openModal(profile);
    edited.button("Check connection").click();
    const url = edited.root.querySelector<HTMLInputElement>('input[type="text"][inputmode="url"]')!;
    url.value = "https://other.example/mcp";
    url.dispatchEvent(new Event("input"));
    edited.client.calls[0].resolve(catalog(["search_issues"]));
    await settle();
    edited.save();

    await eventually(() => expect(edited.onSave).toHaveBeenCalledTimes(1));
    expect(edited.onSave.mock.calls[0][0].catalog).toBeUndefined();
  });

  it("shows the coded error with a retry above the previous catalog", async () => {
    const view = openModal(stored({ catalog: catalog(["search_issues"]) }));
    view.button("Check connection").click();
    view.client.calls[0].reject(new McpError("mcp-unauthorized", "token sk-hidden"));

    await eventually(() =>
      expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
        "The MCP server rejected the credentials.",
      ),
    );
    expect(view.root.textContent).toContain("search_issues");
    view.button("Retry").click();
    expect(view.client.inspect).toHaveBeenCalledTimes(2);
  });

  it("marks the catalog outdated on a URL change and keeps the list check that ended meanwhile", async () => {
    const opened = stored({
      catalog: catalog(["search_issues"]),
      modelAccess: { deniedTools: ["gone"] },
    });
    const current = { ...opened, catalog: catalog(["search_issues", "create_issue"]) };
    const view = openModal(opened, deferredClient(), () => current);
    expect(view.root.querySelector(".attest-mcp-catalog__stale.is-hidden")).not.toBeNull();
    view.typeUrl("https://other.example/mcp");
    expect(view.root.querySelector(".attest-mcp-catalog__stale:not(.is-hidden)")?.textContent).toBe(
      "Catalog is outdated — check the connection",
    );
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    const saved = view.onSave.mock.calls[0][0];
    expect(saved.catalogStale).toBe(true);
    expect(saved.catalog).toEqual(current.catalog);
    expect(saved.modelAccess.deniedTools).toEqual(["gone"]);
  });

  it("keeps denials and marks the catalog outdated when the checked URL is not the saved one", async () => {
    const view = openModal(
      stored({
        catalog: catalog(["delete_issue"]),
        modelAccess: { deniedTools: ["delete_issue"] },
      }),
    );
    view.typeUrl("https://other.example/mcp");
    view.button("Check connection").click();
    view.client.calls[0].resolve(catalog(["search_issues"]));
    await eventually(() => expect(view.root.textContent).toContain("search_issues"));
    view.typeUrl("https://tracker.example/mcp");
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    const saved = view.onSave.mock.calls[0][0];
    expect(saved.catalogStale).toBe(true);
    expect(saved.modelAccess.deniedTools).toEqual(["delete_issue"]);
  });

  it("clears the outdated mark and prunes vanished denials after a check of the saved values", async () => {
    const view = openModal(
      stored({
        catalog: catalog(["gone"]),
        catalogStale: true,
        modelAccess: { deniedTools: ["gone"] },
      }),
    );
    view.button("Check connection").click();
    view.client.calls[0].resolve(catalog(["search_issues"]));
    await eventually(() => expect(view.root.textContent).toContain("search_issues"));
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    const saved = view.onSave.mock.calls[0][0];
    expect(saved.catalogStale).toBeUndefined();
    expect(saved.modelAccess.deniedTools).toEqual([]);
  });

  it("does not prune denials against a catalog the window never showed", async () => {
    const opened = stored({
      catalog: catalog(["search_issues", "delete_issue"]),
      modelAccess: { deniedTools: ["delete_issue"] },
    });
    const current = {
      ...opened,
      catalog: { ...catalog(["search_issues"]), checkedAt: "2026-01-02T00:00:00.000Z" },
    };
    const view = openModal(opened, deferredClient(), () => current);
    view.root
      .querySelector<HTMLButtonElement>('[aria-label="Available to the model: search_issues"]')!
      .click();
    view.save();

    await eventually(() => expect(view.onSave).toHaveBeenCalledTimes(1));
    const saved = view.onSave.mock.calls[0][0];
    expect(saved.modelAccess.deniedTools).toEqual(["delete_issue", "search_issues"]);
    expect(saved.catalog).toEqual(current.catalog);
  });
});
