import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("chat composer source contract", () => {
  it("shows an Instant/Thinking/Deep Research selector beside the source selector and a Thinking level after it", () => {
    const source = readFileSync(resolve("src/apps/obsidian/ui/chat/ChatComposer.ts"), "utf8");
    const levelSource = readFileSync(
      resolve("src/apps/obsidian/ui/chat/chatThinkingLevelDropdown.ts"),
      "utf8",
    );

    expect(source).toContain('{ id: "instant", name: t("chat.composer.researchMode.instant") }');
    expect(source).toContain('{ id: "thinking", name: t("chat.composer.researchMode.thinking") }');
    expect(source).toContain(
      '{ id: "deep-research", name: t("chat.composer.researchMode.deepResearch") }',
    );
    expect(source).not.toContain("deepResearchPreview");
    expect(source).toContain('ariaLabel: t("chat.composer.researchMode.aria")');
    expect(source.indexOf("sourcesModeDropdown")).toBeLessThan(
      source.indexOf("researchModeDropdown"),
    );
    expect(source).toContain(
      'thinkingLevelDropdown.setVisible(currentResearchMode === "thinking")',
    );
    expect(source.indexOf("researchModeDropdown")).toBeLessThan(
      source.indexOf("createThinkingLevelDropdown("),
    );
    expect(levelSource).toContain("name: t(`chat.deepResearch.depth.name.${level}`)");
  });
});
