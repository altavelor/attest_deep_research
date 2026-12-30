// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { DEFAULT_SETTINGS, type AttestSettings } from "@adapters/settings";
import { ModelProfilesSection } from "@apps/obsidian/ui/settings/ModelProfilesSection";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";

beforeEach(installObsidianDomHelpers);
afterEach(resetDom);

it("renders an add action for an empty server list and normal settings rows for configured servers", () => {
  const settings: AttestSettings = { ...DEFAULT_SETTINGS, serverProfiles: [] };
  const section = new ModelProfilesSection({
    app: {} as never,
    t: createTranslator("en").t,
    settings,
    fetchedModelsByServerId: new Map([["server", []]]),
    prober: {} as never,
    saveSettings: vi.fn(async () => {}),
    requestRedisplay: vi.fn(),
  });
  const host = createContainer();

  section.render(host);
  const serverGroup = host.querySelector("section")!;
  expect(serverGroup.firstElementChild?.textContent).toContain("Servers");
  const emptyRows = serverGroup.querySelectorAll(".attest-setting-row");
  expect(emptyRows).toHaveLength(1);
  expect(emptyRows[0]!.textContent).toContain("No servers yet");
  expect(emptyRows[0]!.querySelector("button")).toBeNull();
  const add = serverGroup.querySelector('button[aria-label="Add server"]');
  expect(add?.textContent).toBe("");
  expect(add?.getAttribute("data-icon")).toBe("plus");

  settings.serverProfiles.push({
    id: "server",
    name: "Provider",
    apiFormat: "openai-compatible",
    baseUrl: "https://example.test/v1",
    createdAt: "now",
    updatedAt: "now",
  });
  host.replaceChildren();
  section.render(host);

  const row = host.querySelector('[data-attest-row="server:server"]');
  expect(row?.previousElementSibling?.textContent).toContain("Servers");
  expect(row?.textContent).toContain("Models: 0");
});
