import { App, MarkdownRenderer, type Component } from "obsidian";

import { artifactMarkdown, sanitizeAnswerArtifacts, type AnswerArtifact } from "@core/media";
import type { DocumentImageResolver } from "@application/ports";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { disposeChartArtifacts, renderChartArtifact } from "./chartRenderer";
import { disposeGalleryArtifacts, renderImageGalleryArtifact } from "./imageGalleryRenderer";

export interface ArtifactRenderOptions {
  app: App;
  t: Translate;
  locale: string;
  markdownContext: Component;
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
    switch (artifact.type) {
      case "image-gallery":
        renderImageGalleryArtifact(listEl, artifact, options);
        break;
      case "chart":
        renderChartArtifact(listEl, artifact, options);
        break;
      case "metrics":
      case "timeline":
      case "table":
        renderAsMarkdown(listEl, artifact, options);
        break;
    }
  }
  return true;
}

function renderAsMarkdown(
  listEl: HTMLElement,
  artifact: AnswerArtifact,
  options: ArtifactRenderOptions,
): void {
  const blockEl = listEl.createDiv({ cls: "attest-artifact markdown-rendered" });
  void MarkdownRenderer.render(
    options.app,
    artifactMarkdown(artifact),
    blockEl,
    "",
    options.markdownContext,
  );
}

/** Releases resources the artifacts allocated: image object URLs and chart width observers. */
export function disposeAnswerArtifacts(containerEl: HTMLElement): void {
  disposeGalleryArtifacts(containerEl);
  disposeChartArtifacts(containerEl);
}
