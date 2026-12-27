import { visionVerified } from "@adapters/settings";
import { Setting } from "obsidian";
import {
  applyDisabledState,
  blockReason,
  type ModelProfileCapabilityControlsOptions,
} from "./ModelProfileCapabilityControls";

/** Renders the images switch of a chat-model profile, enabled only once vision is verified. */
export function renderModelProfileImagesControl(
  options: ModelProfileCapabilityControlsOptions,
): void {
  const { t } = options;
  const verified = visionVerified({
    capabilities: {
      chat: true,
      embeddings: false,
      detectionSource: "format-default",
      vision: options.visionCapabilities,
    },
  });
  const reason = blockReason(t, verified, options.visionCapabilities.probe !== undefined);
  const imagesSetting = new Setting(options.containerEl)
    .setClass("attest-profile-modal__toggle-row")
    .setName(t("settings.capabilityControls.images.name"))
    .setDesc(t("settings.capabilityControls.images.desc"))
    .addToggle((toggle) => {
      toggle.setValue(verified && options.imagesEnabled);
      toggle.setDisabled(!verified);
      toggle.onChange(options.onImagesEnabledChange);
    });
  applyDisabledState(imagesSetting, !verified, reason);
}
