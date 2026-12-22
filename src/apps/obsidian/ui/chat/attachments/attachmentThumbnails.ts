import { App, setIcon } from "obsidian";

import type { Translate } from "@adapters/i18n";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import type { TextDirection } from "@core/i18n";
import { ATTACHMENT_SOURCE_URL, type AnswerImage } from "@core/media";
import {
  ImageLightboxModal,
  resolveAnswerImageSource,
  type StoredChatImages,
} from "../artifacts/index";

export interface AttachmentThumbnailOptions {
  app: App;
  t: Translate;
  getDirection?(): TextDirection;
  chatImages?: StoredChatImages;
  /** Adds a remove button to each thumbnail. */
  onRemove?(id: string): void;
}

const LIST_CLASS = "attest-chat__images";
const revokersByList = new WeakMap<Element, Array<() => void>>();

function release(listEl: Element): void {
  for (const revoke of revokersByList.get(listEl) ?? []) revoke();
  revokersByList.delete(listEl);
}

/** Releases the object URLs of every thumbnail list under an element. */
export function disposeAttachmentThumbnails(rootEl: HTMLElement): void {
  for (const listEl of Array.from(rootEl.querySelectorAll(`.${LIST_CLASS}`))) release(listEl);
}

function attachmentImage(attachment: ChatAttachment, t: Translate): AnswerImage {
  const label = attachment.name ?? t("chat.attachments.attached");
  return {
    id: attachment.id,
    chatImage: attachment.chatImage,
    alt: label,
    sourceUrl: ATTACHMENT_SOURCE_URL,
    sourceLabel: label,
  };
}

/** Fills a list with thumbnails of stored pictures, replacing what it showed before. */
export function renderAttachmentThumbnails(
  listEl: HTMLElement,
  attachments: readonly ChatAttachment[],
  options: AttachmentThumbnailOptions,
): void {
  const { t } = options;
  release(listEl);
  listEl.empty();
  listEl.addClass(LIST_CLASS);
  const revokers: Array<() => void> = [];
  revokersByList.set(listEl, revokers);
  const images = attachments.map((attachment) => attachmentImage(attachment, t));
  images.forEach((image, index) => {
    const item = listEl.createDiv({ cls: "attest-chat__image" });
    const open = item.createEl("button", {
      cls: "attest-chat__image-open",
      attr: { type: "button", "aria-label": image.alt, title: image.alt },
    });
    open.addEventListener("click", () => {
      new ImageLightboxModal(options.app, {
        app: options.app,
        t,
        getDirection: () => options.getDirection?.() ?? "ltr",
        ...(options.chatImages ? { chatImages: options.chatImages } : {}),
        images,
        startIndex: index,
        returnFocusTo: open,
      }).open();
    });
    if (options.onRemove) {
      const label = t("chat.files.remove", { name: image.alt });
      const button = item.createEl("button", {
        cls: "attest-chat__image-remove",
        attr: { type: "button", "aria-label": label, title: label },
      });
      setIcon(button, "x");
      button.addEventListener("click", () => options.onRemove?.(image.id));
    }
    void resolveAnswerImageSource(image, options, true).then((resolved) => {
      if (!open.isConnected || revokersByList.get(listEl) !== revokers) {
        resolved?.revoke?.();
        return;
      }
      if (!resolved) {
        open.addClass("is-unavailable");
        setIcon(open, "image-off");
        return;
      }
      if (resolved.revoke) revokers.push(resolved.revoke);
      open.createEl("img", { attr: { src: resolved.src, alt: "" } });
    });
  });
}
