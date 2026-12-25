import type { App } from "obsidian";

import type { DocumentImageResolver } from "@application/ports";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import type { ChatCitationRef } from "../citations/CitationPopover";
import type { Entrance } from "../workflow/index";
import type { StoredChatImages } from "./imageSourceResolver";

export interface ArtifactRenderOptions {
  app: App;
  t: Translate;
  locale: string;
  answerDate: string;
  citation(id: string): ChatCitationRef | undefined;
  openCitation(ref: ChatCitationRef): void;
  getDirection?(): TextDirection;
  documentImages?: DocumentImageResolver;
  chatImages?: StoredChatImages;
  entrance?(artifactId: string): Entrance | null;
}
