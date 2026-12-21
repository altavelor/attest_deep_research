import { sanitizeAnswerArtifacts, type AnswerArtifact } from "@core/media";
import { enterArtifact } from "./artifactMotion";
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
  let entering = 0;
  for (const artifact of safe) {
    const before = listEl.childElementCount;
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
    const figure = listEl.children[before] as HTMLElement | undefined;
    const entrance = artifact.type === "image-gallery" ? null : options.entrance?.(artifact.id);
    if (entrance && figure) {
      enterArtifact(figure, entrance, entering, options.locale);
      entering += 1;
    }
  }
  return true;
}

/** Releases resources the artifacts allocated: image object URLs and chart width observers. */
export function disposeAnswerArtifacts(containerEl: HTMLElement): void {
  disposeGalleryArtifacts(containerEl);
  disposeChartArtifacts(containerEl);
}
