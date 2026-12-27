import type { Translate } from "@adapters/i18n";
import type { ChatImageOwner, ChatImageStore, ImageNormalizer } from "@application/ports";
import { sessionImageOwner, type ChatSessionManager } from "@application/use-cases/chat";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import { ChatAttachmentController } from "./ChatAttachmentController";

export interface RequestImagesContext {
  store: ChatImageStore;
  normalizer: ImageNormalizer;
  sessions: ChatSessionManager;
  t: Translate;
  /** Why the session cannot take pictures now, or null when it can. */
  getRefusal(sessionId: string): string | null;
  /** Redraws the pictures of a session if this view shows it. */
  onChanged(sessionId: string): void;
}

interface SessionImages {
  views: Set<RequestImagesContext>;
  controllers: Map<string, ChatAttachmentController>;
  held: Set<{ sessionId: string; images: ReadonlySet<string> }>;
}

const imagesByManager = new WeakMap<ChatSessionManager, SessionImages>();

/**
 * The pictures waiting in the composer of each session. They belong to the session, not to a view,
 * so switching chats or reopening the view neither loses nor moves them.
 */
export class RequestImages {
  private readonly shared: SessionImages;

  constructor(private readonly context: RequestImagesContext) {
    this.shared = imagesByManager.get(context.sessions) ?? {
      views: new Set(),
      controllers: new Map(),
      held: new Set(),
    };
    imagesByManager.set(context.sessions, this.shared);
    this.shared.views.add(context);
  }

  list(sessionId: string): readonly ChatAttachment[] {
    return this.shared.controllers.get(sessionId)?.list() ?? [];
  }

  refusal(sessionId: string): string | null {
    return this.context.getRefusal(sessionId);
  }

  /** Attaches pictures; those of a session dropped meanwhile are deleted. */
  async add(sessionId: string, files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    const controller = this.controller(sessionId);
    await controller.add(files);
    if (this.context.sessions.getSession(sessionId)) return;
    this.shared.controllers.delete(sessionId);
    for (const { id } of controller.list()) await controller.remove(id);
    controller.dispose();
  }

  restore(sessionId: string, attachments: readonly ChatAttachment[]): void {
    if (!this.context.sessions.getSession(sessionId)) return;
    this.controller(sessionId).restore(attachments);
  }

  async remove(sessionId: string, id: string): Promise<void> {
    await this.shared.controllers.get(sessionId)?.remove(id);
  }

  /**
   * Keeps the files of the pictures a send has taken until the returned release is called, so one
   * removed meanwhile is deleted only if the send did not take place.
   */
  hold(sessionId: string, taken: readonly ChatAttachment[]): () => void {
    const images = new Set(taken.map(({ chatImage }) => chatImage));
    const held = { sessionId, images };
    this.shared.held.add(held);
    return () => {
      this.shared.held.delete(held);
      const controller = this.shared.controllers.get(sessionId);
      if (!controller) return;
      const listed = new Set(controller.list().map(({ chatImage }) => chatImage));
      for (const chatImage of images) {
        if (!listed.has(chatImage)) void controller.discard(chatImage);
      }
    };
  }

  clearSent(sessionId: string, sent: readonly ChatAttachment[]): void {
    this.shared.controllers.get(sessionId)?.forget(new Set(sent.map(({ id }) => id)));
  }

  /** Stops redrawing a closed view; the pictures stay with their sessions. */
  dispose(): void {
    this.shared.views.delete(this.context);
  }

  private controller(sessionId: string): ChatAttachmentController {
    const known = this.shared.controllers.get(sessionId);
    if (known) return known;
    const { sessions, store, normalizer, t } = this.context;
    let owner: ChatImageOwner = { kind: "pending", sessionId };
    const controller = new ChatAttachmentController({
      getOwner: () => {
        const session = sessions.getSession(sessionId);
        if (session) owner = sessionImageOwner(session);
        return owner;
      },
      store,
      normalizer,
      t,
      supportsImages: () => this.context.getRefusal(sessionId) === null,
      getRefusal: () => this.context.getRefusal(sessionId),
      isSent: (chatImage) =>
        [...this.shared.held].some(
          (held) => held.sessionId === sessionId && held.images.has(chatImage),
        ) ||
        sessions.isRunStarting(sessionId) ||
        (sessions
          .getSession(sessionId)
          ?.messages.some((message) =>
            message.attachments?.some((attachment) => attachment.chatImage === chatImage),
          ) ??
          false),
      onChange: () => {
        for (const view of this.shared.views) view.onChanged(sessionId);
      },
    });
    this.shared.controllers.set(sessionId, controller);
    return controller;
  }
}
