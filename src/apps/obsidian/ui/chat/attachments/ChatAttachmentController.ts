import { Notice } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { ChatImageOwner, ChatImageStore, ImageNormalizer } from "@application/ports";
import {
  MAX_ATTACHMENT_INPUT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  type ChatAttachment,
} from "@core/chat/chatAttachment";
import { shownFileName } from "@core/chat/attachedFile";
import { sniffImageFormat } from "@core/media";
import { formatFileSize } from "../context/fileSize";

export interface ChatAttachmentControllerOptions {
  /** The chat that owns new pictures, or the session's pending owner while it has no chat. */
  getOwner(): ChatImageOwner;
  store: ChatImageStore;
  normalizer: ImageNormalizer;
  supportsImages(): boolean;
  /** Says why pictures cannot be attached; the missing vision is named when absent. */
  getRefusal?(): string | null;
  /** Tells whether a sent message, or one being sent, reads a picture, which then stays stored. */
  isSent?(chatImage: string): boolean;
  t: Translate;
  onChange(): void;
}

type Outcome = { attachment: ChatAttachment } | { reason: string };

function fromBase64(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

/**
 * Keeps the pictures waiting to be sent with a session's next question. Each is stored the way it
 * will be sent, so the preview shows exactly what the model gets.
 */
export class ChatAttachmentController {
  private items: ChatAttachment[] = [];
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: ChatAttachmentControllerOptions) {}

  list(): readonly ChatAttachment[] {
    return this.items;
  }

  /** Takes the files one by one, after those asked for earlier; refusals are reported together. */
  add(files: readonly File[]): Promise<void> {
    const run = this.tail.then(() => this.take(files));
    this.tail = run.catch(() => undefined);
    return run;
  }

  restore(attachments: readonly ChatAttachment[]): void {
    const merged = new Map([...attachments, ...this.items].map((item) => [item.id, item]));
    if (merged.size === this.items.length) return;
    this.items = [...merged.values()];
    this.options.onChange();
  }

  async remove(id: string): Promise<void> {
    const removed = this.items.find((item) => item.id === id);
    if (!removed) return;
    this.items = this.items.filter((item) => item !== removed);
    this.options.onChange();
    await this.discard(removed.chatImage);
  }

  /** Takes pictures a started question took with it off the list; their files stay with the chat. */
  forget(ids: ReadonlySet<string>): void {
    const kept = this.items.filter((item) => !ids.has(item.id));
    if (kept.length === this.items.length) return;
    this.items = kept;
    this.options.onChange();
  }

  clear(): void {
    this.forget(new Set(this.items.map((item) => item.id)));
  }

  /** Drops the list; a picture still being prepared is not kept. */
  dispose(): void {
    this.disposed = true;
    this.items = [];
  }

  private async take(files: readonly File[]): Promise<void> {
    const { t } = this.options;
    if (files.length === 0 || this.disposed) return;
    if (!this.options.supportsImages()) {
      new Notice(this.options.getRefusal?.() ?? t("chat.attachments.needVision"));
      return;
    }
    const refused: string[] = [];
    for (const file of files) {
      const outcome = await this.prepare(file);
      if ("reason" in outcome) {
        refused.push(`${shownFileName(file.name)}: ${outcome.reason}`);
      } else if (this.disposed) {
        await this.discard(outcome.attachment.chatImage);
      } else {
        this.items = [...this.items, outcome.attachment];
        this.options.onChange();
      }
    }
    if (refused.length > 0) new Notice(refused.join("\n"));
  }

  private async prepare(file: File): Promise<Outcome> {
    const { t, store, normalizer } = this.options;
    const tooLarge = {
      reason: t("chat.files.tooLarge", { size: formatFileSize(MAX_ATTACHMENT_INPUT_BYTES, t) }),
    };
    if (this.items.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      return { reason: t("chat.attachments.tooMany", { count: MAX_ATTACHMENTS_PER_MESSAGE }) };
    }
    if (file.size > MAX_ATTACHMENT_INPUT_BYTES) return tooLarge;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return { reason: t("chat.files.readFailed") };
    }
    if (bytes.byteLength > MAX_ATTACHMENT_INPUT_BYTES) return tooLarge;
    const format = sniffImageFormat(bytes);
    if (!format) return { reason: t("chat.attachments.notImage") };
    const prepared = await normalizer
      .prepare({ bytes, format }, { reencode: true })
      .catch(() => undefined);
    if (!prepared?.ok) return { reason: t("chat.attachments.unusable") };
    const { mimeType, base64, width, height, byteLength } = prepared.image;
    const id = crypto.randomUUID();
    const saved = await store
      .save(this.options.getOwner(), id, fromBase64(base64), mimeType)
      .catch(() => false);
    if (!saved) return { reason: t("chat.attachments.quota") };
    const name = shownFileName(file.name);
    return {
      attachment: {
        id,
        chatImage: id,
        mimeType,
        width,
        height,
        bytes: byteLength,
        ...(name ? { name } : {}),
      },
    };
  }

  /** Deletes a picture nothing reads; one that cannot be deleted now goes with its chat. */
  async discard(chatImage: string): Promise<void> {
    if (this.options.isSent?.(chatImage)) return;
    await this.options.store.remove(this.options.getOwner(), chatImage).catch(() => undefined);
  }
}
