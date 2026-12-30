import type { Translate } from "@adapters/i18n";
import type { RollbackRefusal } from "@core/chat/lastTurn";

/** Explains to the user why the last turn cannot be rolled back. */
export function rollbackRefusalText(refusal: RollbackRefusal, t: Translate): string {
  return t(`chat.rollback.refusal.${refusal}`);
}
