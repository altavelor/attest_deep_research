import type { Translate } from "@adapters/i18n";
import {
  boundResearchDepth,
  researchSectionView,
  type SavedChatDeepResearch,
  type SavedChatSettings,
} from "@core/chat/savedChat";
import {
  DEFAULT_RESEARCH_PRESET,
  RESEARCH_PRESETS,
  isResearchPreset,
  type ResearchPreset,
} from "@core/research/deepResearch";
import { createMenuDropdown } from "./chatDropdown";
import { researchDepthDescription } from "./deep-research/researchDepthText";

export interface ComposerDepth {
  preset: ResearchPreset;
  locked: boolean;
}

/** Resolves the active research's depth or the chat's choice for its next research. */
export function composerDepth(
  settings: SavedChatSettings,
  research?: SavedChatDeepResearch,
): ComposerDepth {
  const view = researchSectionView(research);
  if (view.status === "ready" && view.active) {
    const { researchId, plan } = view.active;
    return {
      preset: plan?.preset ?? boundResearchDepth(settings, researchId) ?? DEFAULT_RESEARCH_PRESET,
      locked: true,
    };
  }
  return { preset: settings.researchDepth ?? DEFAULT_RESEARCH_PRESET, locked: false };
}

/** Renders the depth selection alongside the research mode. */
export function createResearchDepthDropdown(
  row: HTMLElement,
  anchor: HTMLElement,
  t: Translate,
  getDepth: () => ComposerDepth,
  onSelect: (preset: ResearchPreset) => void,
) {
  const dropdown = createMenuDropdown(row, {
    cls: "attest-chat__dropdown--research-depth",
    menuCls: "attest-chat__research-menu",
    initialId: getDepth().preset,
    ariaLabel: t("chat.deepResearch.depth.label"),
    placeholder: "",
    items: RESEARCH_PRESETS.map((preset) => ({
      id: preset,
      name: t(`chat.deepResearch.depth.name.${preset}`),
      description: researchDepthDescription(t, preset),
    })),
    buttonLabel: (id) => {
      const preset = isResearchPreset(id) ? id : DEFAULT_RESEARCH_PRESET;
      const value = t(`chat.deepResearch.depth.value.${preset}`);
      return {
        full: t("chat.deepResearch.depth.chip", { value }),
        text: value,
        short: t(`chat.deepResearch.depth.short.${preset}`),
      };
    },
    onSelect: (id) => {
      if (isResearchPreset(id) && !dropdown.el.disabled && wrap.isConnected && !getDepth().locked) {
        onSelect(id);
      }
      sync();
    },
  });
  const wrap = dropdown.el.parentElement!;
  let disabled = false;

  function sync(): void {
    const { preset, locked } = getDepth();
    dropdown.setValue(preset);
    dropdown.setDisabled(disabled || locked);
    if (locked) {
      const reason = t("chat.deepResearch.depth.locked");
      dropdown.el.setAttribute("aria-description", reason);
      dropdown.el.title = reason;
      wrap.title = reason;
    } else {
      dropdown.el.removeAttribute("aria-description");
      wrap.removeAttribute("title");
    }
  }

  return {
    setVisible(visible: boolean): void {
      if (!visible) wrap.remove();
      else if (!wrap.parentElement) anchor.after(wrap);
      sync();
    },
    setDisabled(value: boolean): void {
      disabled = value;
      sync();
    },
    sync,
  };
}
