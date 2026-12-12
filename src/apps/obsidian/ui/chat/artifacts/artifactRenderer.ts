import { App } from "obsidian";

import { sanitizeAnswerArtifacts, type AnswerArtifact } from "@core/media";
import type { DocumentImageResolver } from "@application/ports";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { disposeChartArtifacts, renderChartArtifact } from "./chartRenderer";
import { disposeGalleryArtifacts, renderImageGalleryArtifact } from "./imageGalleryRenderer";

export interface ArtifactRenderOptions {
  app: App;
  t: Translate;
  locale: string;
  getDirection?(): TextDirection;
  documentImages?: DocumentImageResolver;
}

export function renderAnswerArtifacts(
  containerEl: HTMLElement,
  artifacts: readonly AnswerArtifact[] | undefined,
  options: ArtifactRenderOptions,
): boolean {
  const safe = sanitizeAnswerArtifacts(artifacts);
  if (!safe) return false;

  const listEl = containerEl.createDiv({ cls: "attest-artifacts" });
  for (const artifact of safe) {
    if (artifact.type === "image-gallery") {
      renderImageGalleryArtifact(listEl, artifact, options);
    } else {
      renderChartArtifact(listEl, artifact, options);
    }
  }
  return true;
}

/** Releases resources the artifacts allocated: image object URLs and chart width observers. */
export function disposeAnswerArtifacts(containerEl: HTMLElement): void {
  disposeGalleryArtifacts(containerEl);
  disposeChartArtifacts(containerEl);
}
