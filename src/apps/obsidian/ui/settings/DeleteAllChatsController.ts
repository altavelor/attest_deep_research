import type { App } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { DeleteAllChatsResult } from "@application/use-cases/chat";
import { toUserMessage } from "@core/errors";
import type { TextDirection } from "@core/i18n";
import { DeleteAllChatsModal } from "./DeleteAllChatsModal";

export interface DeleteAllChatsControllerOptions {
  app: App;
  t: Translate;
  getDirection(): TextDirection;
  deleteAll(): Promise<DeleteAllChatsResult>;
  afterDelete(): Promise<void>;
  notify(message: string): void;
}

/**
 * Runs the delete-all-chats action behind a confirmation dialog. It ignores a second request
 * while a deletion is running, refreshes open chat views afterwards, and reports the outcome in
 * a notice.
 */
export class DeleteAllChatsController {
  private running = false;

  constructor(private readonly options: DeleteAllChatsControllerOptions) {}

  request(): void {
    if (this.running) return;
    new DeleteAllChatsModal(this.options.app, {
      t: this.options.t,
      direction: this.options.getDirection(),
      onConfirm: () => void this.run(),
    }).open();
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const { t } = this.options;
    try {
      const result = await this.options.deleteAll();
      await this.options.afterDelete();
      const rest = result.kept + result.failed;
      const summary =
        rest === 0
          ? t("settings.advanced.deleteChats.done", { count: result.deleted })
          : t("settings.advanced.deleteChats.incomplete", { deleted: result.deleted, rest });
      this.options.notify(
        result.pagesKept === 0
          ? summary
          : `${summary} ${t("settings.advanced.deleteChats.pagesKept", { count: result.pagesKept })}`,
      );
    } catch (error) {
      this.options.notify(toUserMessage(error));
    } finally {
      this.running = false;
    }
  }
}
