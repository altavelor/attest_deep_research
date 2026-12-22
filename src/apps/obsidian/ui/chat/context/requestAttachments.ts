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

export interface RequestAttachmentsContext {
  app: App;
  t: Translate;
  getDirection(): TextDirection;
  isMobile: boolean;
  store: AttachedFileStore | undefined;
  sessions: ChatSessionManager;
  /** Redraws the chips of a session if it is displayed, and saves its chat. */
  onChanged(sessionId: string): void;
  logError?(error: unknown): void;
}

/**
 * What the composer's add button and attachment chips do to a session's attached paths. Every
 * operation is bound to the session it started from, so switching chats cannot redirect a file.
 */
export class RequestAttachments {
  constructor(private readonly context: RequestAttachmentsContext) {}

  async open(sessionId: string): Promise<void> {
    const { app, t } = this.context;
    const attached = this.attached(sessionId);
    const stored = new Set(attached.filter(isAttachedFilePath));
    const controller = this.controller(sessionId);
    const refs = stored.size > 0 && controller ? await controller.refs() : [];
    new AddToRequestModal(app, {
      files: app.vault
        .getFiles()
        .filter((file) => isContextDocumentPath(file.path))
        .sort((left, right) => left.path.localeCompare(right.path)),
      selectedPaths: attached.filter((path) => !isAttachedFilePath(path)),
      diskFiles: refs.filter((ref) => stored.has(attachedFilePath(ref))),
      images: { allowed: false, reason: t("chat.files.imagesUnsupported") },
      t,
      getDirection: () => this.context.getDirection(),
      onSubmit: (result) => void this.apply(sessionId, result),
    }).open();
  }

  remove(sessionId: string, path: string): void {
    this.setAttached(
      sessionId,
      this.attached(sessionId).filter((candidate) => candidate !== path),
    );
    void this.release(sessionId, [path]);
  }

  private async apply(sessionId: string, result: AddToRequestResult): Promise<void> {
    const dropped = new Set(result.dropDiskFiles);
    const kept = this.attached(sessionId).filter(
      (path) => isAttachedFilePath(path) && !dropped.has(path),
    );
    this.setAttached(sessionId, [...result.vaultPaths, ...kept]);
    await this.release(sessionId, result.dropDiskFiles);
    const controller = this.controller(sessionId);
    if (!controller || result.diskFiles.length === 0) return;
    const { paths } = await controller.addFiles(result.diskFiles);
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
