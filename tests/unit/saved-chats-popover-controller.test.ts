// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

const { positionSavedChatsPopover, renderSavedChatsPopoverContent } = vi.hoisted(() => ({
  positionSavedChatsPopover: vi.fn(),
  renderSavedChatsPopoverContent: vi.fn(),
}));

vi.mock("@apps/obsidian/ui/chat/history/SavedChatsPanel", () => ({
  positionSavedChatsPopover,
  renderSavedChatsPopoverContent,
}));

import { SavedChatsPopoverController } from "@apps/obsidian/ui/chat/history/SavedChatsPopoverController";

function controller(chats: () => unknown[] = () => []) {
  const host = document.createElement("div");
  const refreshSavedChats = vi.fn().mockResolvedValue(undefined);
  const instance = new SavedChatsPopoverController({
    hostEl: Object.assign(host, {
      createDiv: (options: { cls: string }) => {
        const element = document.createElement("div");
        element.className = options.cls;
        host.append(element);
        return element;
      },
    }),
    getSavedChats: chats as never,
    getCurrentChatId: () => null,
    t: ((key: string) => key) as never,
    onOpenChat: vi.fn(),
    onRenameChat: vi.fn(),
    onToggleFavorite: vi.fn(),
    onDeleteChat: vi.fn(),
    getChatStatus: () => "idle" as const,
    onStopChat: vi.fn(),
    onForkChat: vi.fn(),
    refreshSavedChats,
  });
  return { instance, host, refreshSavedChats };
}

describe("SavedChatsPopoverController", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens at once, redraws when the refresh changed the list and closes on a repeated toggle", async () => {
    let chats: unknown[] = [];
    const state = controller(() => chats);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.refreshSavedChats.mockReturnValue(held);
    const anchor = document.createElement("button");

    const opening = state.instance.toggle(anchor);

    expect(state.instance.isOpen()).toBe(true);
    expect(renderSavedChatsPopoverContent).toHaveBeenCalledOnce();
    expect(positionSavedChatsPopover).toHaveBeenCalledWith(
      state.host,
      anchor,
      expect.any(HTMLElement),
    );
    chats = [{ id: "chat-1" }];
    release();
    await opening;
    expect(state.refreshSavedChats).toHaveBeenCalledOnce();
    expect(renderSavedChatsPopoverContent).toHaveBeenCalledTimes(2);

    await state.instance.toggle(anchor);

    expect(state.instance.isOpen()).toBe(false);
    expect(state.host.children).toHaveLength(0);
  });

  it("keeps the open list when the refresh changed nothing or the popover was closed meanwhile", async () => {
    let chats: unknown[] = [];
    const state = controller(() => chats);
    const anchor = document.createElement("button");
    await state.instance.toggle(anchor);
    expect(renderSavedChatsPopoverContent).toHaveBeenCalledOnce();
    state.instance.close();

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.refreshSavedChats.mockReturnValue(held);
    const opening = state.instance.toggle(anchor);
    state.instance.close();
    chats = [{ id: "chat-1" }];
    release();
    await opening;

    expect(renderSavedChatsPopoverContent).toHaveBeenCalledTimes(2);
  });

  it("closes when a pointer lands outside both the popover and its anchor", async () => {
    const state = controller();
    const anchor = document.body.appendChild(document.createElement("button"));
    const outside = document.body.appendChild(document.createElement("button"));
    try {
      await state.instance.toggle(anchor);
      outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));

      expect(state.instance.isOpen()).toBe(false);
    } finally {
      anchor.remove();
      outside.remove();
      state.instance.close();
    }
  });

  it("keeps the chosen history size after reopening and resets it with Home", async () => {
    const { instance, host } = controller();
    const anchor = document.createElement("button");
    const popover = () => host.firstElementChild as HTMLElement;
    const grip = () => popover().querySelector<HTMLButtonElement>(".attest-chat__history-resize")!;
    const press = (key: string) => grip().dispatchEvent(new KeyboardEvent("keydown", { key }));
    await instance.toggle(anchor);
    Object.defineProperties(popover(), {
      offsetWidth: { value: 320 },
      offsetHeight: { value: 240 },
    });

    press("ArrowLeft");
    instance.close();
    await instance.toggle(anchor);
    expect(popover().style.getPropertyValue("--attest-history-width")).toBe("336px");

    press("Home");
    expect(popover().style.getPropertyValue("--attest-history-width")).toBe("");
    instance.close();
  });

  it("rerenders with the selected tab when panel interaction changes it", async () => {
    const state = controller();
    const anchor = document.createElement("button");

    await state.instance.toggle(anchor);
    const firstOptions = renderSavedChatsPopoverContent.mock.calls[0]?.[1] as {
      onTabChange(tab: "favorites"): void;
    };
    firstOptions.onTabChange("favorites");

    expect(renderSavedChatsPopoverContent).toHaveBeenLastCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ activeTab: "favorites" }),
    );
    state.instance.close();
  });
});
