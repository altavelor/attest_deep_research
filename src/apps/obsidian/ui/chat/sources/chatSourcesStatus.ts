import type { Translate } from "@adapters/i18n";
import type { WebIndexStatus } from "@core/chat/webIndexStatus";

export interface VaultSearchStatus {
  searched: boolean;
  indexName: string;
}

export interface ChatSourcesStatus {
  web: WebIndexStatus;
  vault: VaultSearchStatus;
}

export type SourceStatusTone = "on" | "off" | "warning";

export interface SourceStatusLine {
  text: string;
  tone: SourceStatusTone;
}

export function webIndexStatusLine(status: WebIndexStatus, t: Translate): SourceStatusLine {
  if (status.kind === "on") {
    return { text: t("chat.sources.webIndex.on", { model: status.model }), tone: "on" };
  }
  return {
    text: t(`chat.sources.webIndex.${status.kind}`),
    tone: status.kind === "no-model" ? "warning" : "off",
  };
}

export function vaultSearchStatusLine(status: VaultSearchStatus, t: Translate): SourceStatusLine {
  const state = status.searched ? "on" : "off";
  return { text: t(`chat.sources.vaultSearch.${state}`, { index: status.indexName }), tone: state };
}
