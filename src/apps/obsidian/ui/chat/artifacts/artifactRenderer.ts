import { sanitizeAnswerArtifacts, type AnswerArtifact } from "@core/media";
import { renderBlockArtifact } from "./blockRenderer";
import { disposeChartArtifacts } from "./chartRenderer";
import { disposeGalleryArtifacts, renderImageGalleryArtifact } from "./imageGalleryRenderer";
import type { ArtifactRenderOptions } from "./renderOptions";

export type { ArtifactRenderOptions } from "./renderOptions";

export function renderAnswerArtifacts(
  containerEl: HTMLElement,
  artifacts: readonly AnswerArtifact[] | undefined,
  options: ArtifactRenderOptions,
): boolean {
  const safe = sanitizeAnswerArtifacts(artifacts);
  if (!safe) return false;

  const listEl = containerEl.createDiv({ cls: "attest-artifacts" });
  for (const artifact of safe) {
    switch (artifact.type) {
      case "image-gallery":
        renderImageGalleryArtifact(listEl, artifact, options);
        break;
      case "chart":
      case "metrics":
      case "timeline":
      case "table":
        renderBlockArtifact(listEl, artifact, options);
        break;
    }
  }
  return true;
}

/** Releases resources the artifacts allocated: image object URLs and chart width observers. */
export function disposeAnswerArtifacts(containerEl: HTMLElement): void {
  disposeGalleryArtifacts(containerEl);
  disposeChartArtifacts(containerEl);
}
