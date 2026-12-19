// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_INDEX_PROFILE, DEFAULT_SETTINGS, type AttestSettings } from "@adapters/settings";
import { ModelProfilesSection } from "@apps/obsidian/ui/settings/ModelProfilesSection";
import { createTranslator } from "@adapters/i18n";
import { settle } from "../support/async";
import { createContainer, installObsidianDomHelpers, resetDom } from "../support/domHarness";

const t = createTranslator("en").t;

function openRowMenu(container: HTMLElement, id: string): HTMLElement[] {
  container.querySelector<HTMLElement>(`[data-attest-row="${id}"] [aria-haspopup="menu"]`)!.click();
  const menu = Array.from(document.body.querySelectorAll(".menu")).at(-1)!;
  return Array.from(menu.querySelectorAll<HTMLElement>(".menu-item"));
}

describe("ModelProfilesSection", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("sets an available embedding profile as default and keeps a suspended profile disabled", async () => {
    const settings: AttestSettings = {
      ...DEFAULT_SETTINGS,
      indexProfiles: [],
      embeddingModelProfiles: [
        {
          id: "available",
          name: "Available embeddings",
          serverProfileId: "server",
          modelName: "embed",
          createdAt: "now",
          updatedAt: "now",
        },
        {
          id: "suspended",
          name: "Suspended embeddings",
          serverProfileId: "server",
          modelName: "embed-2",
          isSuspended: true,
          createdAt: "now",
          updatedAt: "now",
        },
      ],
    };
    const saveSettings = vi.fn(async () => {});
    const requestRedisplay = vi.fn();
    const section = new ModelProfilesSection({
      app: {} as never,
      t,
      settings,
      fetchedModelsByServerId: new Map(),
      prober: {
        statusFor: () => ({ tools: "not-tested", agent: "not-tested" }),
        isChatProfileTestRunning: () => false,
      } as never,
      saveSettings,
      requestRedisplay,
    });
    const container = createContainer();

    section.render(container);
    const [suspendedDefault] = openRowMenu(container, "embedding:suspended");
    expect(suspendedDefault!.getAttribute("aria-disabled")).toBe("true");
    const [availableDefault] = openRowMenu(container, "embedding:available");
    expect(availableDefault!.textContent).toBe(t("settings.models.embedding.setDefaultAction"));
    availableDefault!.click();
    await settle();

    expect(settings.activeEmbeddingModelProfileId).toBe("available");
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(requestRedisplay).toHaveBeenCalledTimes(1);

    container.empty();
    section.render(container);
    expect(container.querySelector(".attest-settings__category-heading")).toBe(
      container.querySelector('[data-attest-row="models"]'),
    );
    const [currentDefault, staleDelete] = openRowMenu(container, "embedding:available");
    expect(currentDefault!.getAttribute("aria-disabled")).toBe("true");
    expect(currentDefault!.textContent).toContain(t("settings.models.embedding.defaultAction"));
    const badge = container.querySelector(".attest-setting-row__badge");
    expect(badge?.closest("[data-attest-row]")?.getAttribute("data-attest-row")).toBe(
      "embedding:available",
    );
    expect(badge?.getAttribute("title")).toBe(t("settings.models.embedding.defaultBadgeTitle"));
    expect(staleDelete!.textContent).toBe("Delete");
    expect(staleDelete!.getAttribute("aria-disabled")).toBeNull();

    settings.indexProfiles.push({ ...DEFAULT_INDEX_PROFILE, embeddingModelProfileId: "available" });
    staleDelete!.click();
    await settle();
    expect(settings.embeddingModelProfiles.map((profile) => profile.id)).toContain("available");
    expect(saveSettings).toHaveBeenCalledTimes(1);

    container.empty();
    section.render(container);
    const [, blockedDelete] = openRowMenu(container, "embedding:available");
    expect(blockedDelete!.getAttribute("aria-disabled")).toBe("true");
    expect(blockedDelete!.textContent).toContain(
      t("settings.models.embedding.deleteBlockedTooltip"),
    );
  });

  it("routes the chat-model button and menu to the same profile test", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      chatModelProfiles: [
        {
          id: "chat",
          name: "Research model",
          serverProfileId: "server",
          modelName: "chat-model",
          toolsEnabled: true,
          noteMutationAccess: false,
          reasoning: { mode: "off" as const, summary: "off" as const },
          createdAt: "now",
          updatedAt: "now",
        },
      ],
    };
    const prober = {
      statusFor: () => ({ tools: "not-verified", agent: "not-tested" }),
      isChatProfileTestRunning: () => false,
      testChatProfile: vi.fn(async () => {}),
    };
    const section = new ModelProfilesSection({
      app: {} as never,
      t,
      settings,
      fetchedModelsByServerId: new Map(),
      prober: prober as never,
      saveSettings: vi.fn(async () => {}),
      requestRedisplay: vi.fn(),
    });
    const container = createContainer();

    section.render(container);
    const action = container.querySelector<HTMLButtonElement>(
      ".attest-settings__test-capabilities-action",
    )!;
    expect(action.textContent).toBe("Test");
    const [testFromMenu] = openRowMenu(container, "chat:chat");
    expect(testFromMenu!.textContent).toBe("Test capabilities");

    action.click();
    expect(prober.testChatProfile).toHaveBeenCalledExactlyOnceWith("chat");

    prober.statusFor = () => ({ tools: "verified", agent: "not-tested" });
    container.empty();
    section.render(container);
    expect(container.querySelector(".attest-settings__test-capabilities-action")).toBeNull();
    const [retest] = openRowMenu(container, "chat:chat");
    retest!.click();
    expect(prober.testChatProfile).toHaveBeenNthCalledWith(2, "chat");
  });

  it("locks the chat-model probe action while a probe is running", async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      chatModelProfiles: [
        {
          id: "chat",
          name: "Research model",
          serverProfileId: "server",
          modelName: "chat-model",
          toolsEnabled: true,
          noteMutationAccess: false,
          reasoning: { mode: "off" as const, summary: "off" as const },
          createdAt: "now",
          updatedAt: "now",
        },
      ],
    };
    const prober = {
      statusFor: () => ({ tools: "testing", agent: "testing" }),
      isChatProfileTestRunning: () => true,
      testChatProfile: vi.fn(async () => {}),
    };
    const section = new ModelProfilesSection({
      app: {} as never,
      t,
      settings,
      fetchedModelsByServerId: new Map(),
      prober: prober as never,
      saveSettings: vi.fn(async () => {}),
      requestRedisplay: vi.fn(),
    });
    const container = createContainer();

    section.render(container);
    const action = container.querySelector<HTMLButtonElement>(
      ".attest-settings__test-capabilities-action",
    )!;
    expect(action.disabled).toBe(true);
    expect(action.hasClass("is-testing")).toBe(true);
    const [testFromMenu] = openRowMenu(container, "chat:chat");
    expect(testFromMenu!.getAttribute("aria-disabled")).toBe("true");

    action.click();
    testFromMenu!.click();
    await settle();

    expect(prober.testChatProfile).not.toHaveBeenCalled();
  });

  it("deletes an unused server profile but disables deletion while it is referenced", async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      serverProfiles: [
        {
          id: "unused",
          name: "Unused server",
          apiFormat: "openai-compatible" as const,
          baseUrl: "https://unused.example.com/v1",
          createdAt: "now",
          updatedAt: "now",
        },
        {
          id: "used",
          name: "Used server",
          apiFormat: "openai-compatible" as const,
          baseUrl: "https://used.example.com/v1",
          createdAt: "now",
          updatedAt: "now",
        },
      ],
      chatModelProfiles: [
        {
          id: "chat",
          name: "Chat",
          serverProfileId: "used",
          modelName: "model",
          toolsEnabled: false,
          noteMutationAccess: false,
          reasoning: { mode: "off" as const, summary: "off" as const },
          createdAt: "now",
          updatedAt: "now",
        },
      ],
    };
    const saveSettings = vi.fn(async () => {});
    const section = new ModelProfilesSection({
      app: {} as never,
      t,
      settings,
      fetchedModelsByServerId: new Map(),
      prober: {
        statusFor: () => ({ tools: "not-tested", agent: "not-tested" }),
        isChatProfileTestRunning: () => false,
      } as never,
      saveSettings,
      requestRedisplay: vi.fn(),
    });
    const container = createContainer();

    section.render(container);
    const [usedDelete] = openRowMenu(container, "server:used");
    expect(usedDelete!.getAttribute("aria-disabled")).toBe("true");

    const [unusedDelete] = openRowMenu(container, "server:unused");
    expect(unusedDelete!.textContent).toBe("Delete");
    unusedDelete!.click();
    await settle();
    expect(settings.serverProfiles.map((profile) => profile.id)).toEqual(["used"]);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });
});
