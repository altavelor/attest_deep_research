import { Notice, type App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { AttachedFileStore, ChatImageOwner } from "@application/ports";
import { sessionImageOwner, type ChatSessionManager } from "@application/use-cases/chat";
import {
  attachedFilePath,
  isAttachedFilePath,
  MAX_DISK_FILE_BYTES,
  MOBILE_MAX_DISK_FILE_BYTES,
} from "@core/chat/attachedFile";
import type { TextDirection } from "@core/i18n";
import { AddToRequestModal, type AddToRequestResult } from "./AddToRequestModal";
import { AttachedFilesController } from "./AttachedFilesController";
import { isContextDocumentPath } from "./attachmentPaths";
import type { RequestImages } from "../attachments/RequestImages";

export interface RequestAttachmentsContext {
  app: App;
  t: Translate;
  getDirection(): TextDirection;
  isMobile: boolean;
  store: AttachedFileStore | undefined;
  /** The pictures of the composer; absent when pictures cannot be stored. */
  images?: RequestImages;
  sessions: ChatSessionManager;
  /** Redraws the chips of a session if it is displayed, and saves its chat. */
  onChanged(sessionId: string): void;
  logError?(error: unknown): void;
}

type PendingCopies = Map<string, Promise<void>>;

const pendingByManager = new WeakMap<ChatSessionManager, PendingCopies>();

/**
 * What the composer's add button and attachment chips do to a session's attached paths. Every
 * operation is bound to the session it started from, so switching chats cannot redirect a file.
 */
export class RequestAttachments {
  private readonly pending: PendingCopies;

  constructor(private readonly context: RequestAttachmentsContext) {
    this.pending = pendingByManager.get(context.sessions) ?? new Map<string, Promise<void>>();
    pendingByManager.set(context.sessions, this.pending);
  }

  /** Resolves when what was chosen for a session so far is attached; undefined when nothing waits. */
  settled(sessionId: string): Promise<void> | undefined {
    return this.pending.get(sessionId);
  }

  /** Removes the chips a started run took, and keeps those added since. */
  clearSent(sessionId: string, sent: readonly string[]): void {
    const taken = new Set(sent);
    this.context.sessions.update(sessionId, {
      attachedContextPaths: this.attached(sessionId).filter((path) => !taken.has(path)),
    });
  }

  async open(sessionId: string): Promise<void> {
    const { app, t } = this.context;
    const attached = this.attached(sessionId);
    const stored = new Set(attached.filter(isAttachedFilePath));
    const controller = this.controller(sessionId);
    const refs = stored.size > 0 && controller ? await controller.refs() : [];
    const imageRefusal = this.context.images
      ? this.context.images.refusal(sessionId)
      : t("chat.attachments.needVision");
    new AddToRequestModal(app, {
      files: app.vault
        .getFiles()
        .filter((file) => isContextDocumentPath(file.path))
        .sort((left, right) => left.path.localeCompare(right.path)),
      selectedPaths: attached.filter((path) => !isAttachedFilePath(path)),
      diskFiles: refs.filter((ref) => stored.has(attachedFilePath(ref))),
      images: { allowed: imageRefusal === null, reason: imageRefusal ?? "" },
      t,
      getDirection: () => this.context.getDirection(),
      onSubmit: (result) => this.enqueue(sessionId, () => this.apply(sessionId, result)),
    }).open();
  }

  /** Attaches pictures and files handed to the composer by paste or drop. */
  add(sessionId: string, images: readonly File[], files: readonly File[]): void {
    this.enqueue(sessionId, async () => {
      await this.addFiles(sessionId, files);
      await this.context.images?.add(sessionId, images);
    });
  }

  remove(sessionId: string, path: string): void {
    this.setAttached(
      sessionId,
      this.attached(sessionId).filter((candidate) => candidate !== path),
    );
    void this.release(sessionId, [path]);
  }

  /** Choices for one session are applied one after another, so they share its file limit. */
  private enqueue(sessionId: string, work: () => Promise<void>): void {
    const tail: Promise<void> = (this.pending.get(sessionId) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) => this.context.logError?.(error))
      .finally(() => {
        if (this.pending.get(sessionId) === tail) this.pending.delete(sessionId);
      });
    this.pending.set(sessionId, tail);
  }

  private async apply(sessionId: string, result: AddToRequestResult): Promise<void> {
    const dropped = new Set(result.dropDiskFiles);
    const kept = this.attached(sessionId).filter(
      (path) => isAttachedFilePath(path) && !dropped.has(path),
    );
    this.setAttached(sessionId, [...result.vaultPaths, ...kept]);
    await this.release(sessionId, result.dropDiskFiles);
    await this.addFiles(sessionId, result.diskFiles);
    await this.context.images?.add(sessionId, result.images);
  }

  private async addFiles(sessionId: string, files: readonly File[]): Promise<void> {
    const controller = this.controller(sessionId);
    if (!controller || files.length === 0) return;
    const { paths } = await controller.addFiles(files);
    if (!this.context.sessions.getSession(sessionId)) {
      for (const path of paths) await this.discard(controller, path);
      return;
    }
    if (paths.length > 0) this.setAttached(sessionId, [...this.attached(sessionId), ...paths]);
  }

  /** A run that is just starting reads the chips it was given, so nothing is deleted under it. */
  private async release(sessionId: string, paths: readonly string[]): Promise<void> {
    const controller = this.controller(sessionId);
    if (!controller || this.context.sessions.isRunStarting(sessionId)) return;
    for (const path of paths) await this.discard(controller, path);
  }

  /** A copy that cannot be deleted now is still removed with its chat. */
  private async discard(controller: AttachedFilesController, path: string): Promise<void> {
    try {
      await controller.release(path);
    } catch (error) {
      this.context.logError?.(error);
    }
  }

  private controller(sessionId: string): AttachedFilesController | undefined {
    const { store, sessions, t, isMobile } = this.context;
    if (!store) return undefined;
    let owner: ChatImageOwner = { kind: "pending", sessionId };
    const getOwner = (): ChatImageOwner => {
      const session = sessions.getSession(sessionId);
      if (session) owner = sessionImageOwner(session);
      return owner;
    };
    getOwner();
    return new AttachedFilesController({
      store,
      getOwner,
      getSentPaths: () =>
        new Set(
          sessions.getSession(sessionId)?.messages.flatMap((message) => message.contextPaths ?? []),
        ),
      getAttachedPaths: () => this.attached(sessionId),
      platformMaxBytes: isMobile ? MOBILE_MAX_DISK_FILE_BYTES : MAX_DISK_FILE_BYTES,
      t,
      notify: (message) => new Notice(message),
    });
  }

  private attached(sessionId: string): string[] {
    return this.context.sessions.getSession(sessionId)?.attachedContextPaths ?? [];
  }

  private setAttached(sessionId: string, attachedContextPaths: string[]): void {
    this.context.sessions.update(sessionId, { attachedContextPaths });
    this.context.onChanged(sessionId);
  }
}
