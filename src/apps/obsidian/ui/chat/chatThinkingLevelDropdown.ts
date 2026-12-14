import type { Translate } from "@adapters/i18n";
import { readsPagesThroughIndex, thinkingWorkLimits } from "@core/research";
import {
  DEFAULT_RESEARCH_PRESET,
  RESEARCH_PRESETS,
  isResearchPreset,
  type ResearchPreset,
} from "@core/research/deepResearch";
import { createMenuDropdown } from "./chatDropdown";

function levelDescription(t: Translate, level: ResearchPreset): string {
  const limits = t("chat.thinking.level.description", { ...thinkingWorkLimits(level) });
  return readsPagesThroughIndex("thinking", level)
    ? limits
    : `${limits} · ${t("chat.thinking.level.noWebIndex")}`;
}

/** Renders the Thinking work level selection alongside the research mode. */
export function createThinkingLevelDropdown(
  row: HTMLElement,
  anchor: HTMLElement,
  t: Translate,
  getLevel: () => ResearchPreset,
  onSelect: (level: ResearchPreset) => void,
) {
  const dropdown = createMenuDropdown(row, {
    cls: "attest-chat__dropdown--thinking-level",
    menuCls: "attest-chat__research-menu",
    initialId: getLevel(),
    ariaLabel: t("chat.thinking.level.label"),
    placeholder: "",
    items: RESEARCH_PRESETS.map((level) => ({
      id: level,
      name: t(`chat.deepResearch.depth.name.${level}`),
      description: levelDescription(t, level),
    })),
    buttonLabel: (id) => {
      const level = isResearchPreset(id) ? id : DEFAULT_RESEARCH_PRESET;
      const value = t(`chat.deepResearch.depth.value.${level}`);
      return {
        full: t("chat.thinking.level.chip", { value }),
        text: value,
        short: t(`chat.deepResearch.depth.short.${level}`),
      };
    },
    onSelect: (id) => {
      if (isResearchPreset(id) && !dropdown.el.disabled && wrap.isConnected) onSelect(id);
      dropdown.setValue(getLevel());
    },
  });
  const wrap = dropdown.el.parentElement!;

  return {
    setVisible(visible: boolean): void {
      if (!visible) wrap.remove();
      else if (!wrap.parentElement) anchor.after(wrap);
      dropdown.setValue(getLevel());
    },
    setDisabled: dropdown.setDisabled,
  };
}
