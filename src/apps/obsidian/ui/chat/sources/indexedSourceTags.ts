import type { Translate } from "@adapters/i18n";
import type { ChatSourceStorageTag, ChatSourceTags } from "@core/chat/chatSourceRows";

export function renderSourceTags(parent: HTMLElement, tags: ChatSourceTags, t: Translate): void {
  const list = parent.createDiv({ cls: "attest-chat-index__tag-list" });
  const labels = tags.storage.map((tag) => {
    const text = storageLabel(tag, tags, t);
    list.createSpan({ cls: `attest-chat-index__tag is-${tag}`, text });
    return text;
  });
  const use = t(`chat.sources.use.${tags.use}`);
  list.createSpan({ cls: `attest-chat-index__use is-${tags.use}`, text: use });
  parent.setAttr("title", [...labels, use].join(", "));
}

export function renderStorageWords(parent: HTMLElement, tags: ChatSourceTags, t: Translate): void {
  if (!tags.storage.length) return;
  parent.createDiv({
    cls: "attest-chat-index__storage-words",
    text: tags.storage.map((tag) => t(`chat.sources.storage.${tag}`)).join(" · "),
  });
}

function storageLabel(tag: ChatSourceStorageTag, tags: ChatSourceTags, t: Translate): string {
  const name = t(`chat.sources.tag.${tag}`);
  if (tag !== "web-index" || !tags.indexState) return name;
  return t("chat.sources.tag.qualified", {
    tag: name,
    state: t(`chat.sources.tag.${tags.indexState}`),
  });
}
