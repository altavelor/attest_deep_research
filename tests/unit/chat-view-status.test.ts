import { createTranslator } from "@adapters/i18n";
import {
  contextWindowStatus,
  hasBuiltInSources,
  searchUnavailableMessage,
} from "@apps/obsidian/ui/chat/chatViewStatus";

const t = createTranslator("en").t;

describe("chat view status", () => {
  it.each([
    ["indexOnly", t("chat.status.noIndex")],
    ["webOnly", "Enable web search in Attest settings to use this search mode."],
  ] as const)(
    "reports the missing source of %s unless the turn offers MCP tools, and a missing model always",
    (searchMode, message) => {
      const input = { chatModelProfileId: "model", searchMode, isWebSearchEnabled: false };
      expect(searchUnavailableMessage({ ...input, mcpToolsOffered: false }, t)).toBe(message);
      expect(searchUnavailableMessage({ ...input, mcpToolsOffered: true }, t)).toBeNull();
      for (const mcpToolsOffered of [false, true]) {
        expect(
          searchUnavailableMessage({ ...input, chatModelProfileId: "", mcpToolsOffered }, t),
        ).toBe(t("chat.status.noChatModel"));
      }
    },
  );

  it("counts the index only when usable and the web only with web search enabled", () => {
    const input = { hasUsableIndex: true, isWebSearchEnabled: true };
    expect(hasBuiltInSources({ ...input, searchMode: "none" })).toBe(false);
    expect(hasBuiltInSources({ ...input, searchMode: "indexOnly" })).toBe(true);
    expect(hasBuiltInSources({ ...input, searchMode: "webOnly" })).toBe(true);
    expect(hasBuiltInSources({ ...input, hasUsableIndex: false, searchMode: "indexOnly" })).toBe(
      false,
    );
    expect(hasBuiltInSources({ ...input, isWebSearchEnabled: false, searchMode: "webOnly" })).toBe(
      false,
    );
    expect(hasBuiltInSources({ ...input, hasUsableIndex: false, searchMode: "indexAndWeb" })).toBe(
      true,
    );
    expect(
      hasBuiltInSources({
        hasUsableIndex: false,
        isWebSearchEnabled: false,
        searchMode: "indexAndWeb",
      }),
    ).toBe(false);
  });

  it("formats context-window warnings from token usage", () => {
    expect(contextWindowStatus(850, 1_000, t)).toMatchObject({
      usedPercent: 85,
      isWarning: true,
      ariaLabel: "Context window warning: 85% used, 15% left",
    });
  });
});
