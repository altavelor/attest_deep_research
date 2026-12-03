import type { MessageKey, Translate } from "@adapters/i18n";
import type { Menu } from "obsidian";
import { showDropdownMenu } from "../chatDropdown";

interface RowMenuActions {
  readonly position: number;
  readonly stageSize: number;
  readonly saved: boolean;
  readonly enabled: boolean;
  readonly canPickSource: boolean;
  readonly hasSources: boolean;
  move(position: number): void;
  openSources(): void;
  clearSources(): void;
  toggleEnabled(): void;
  remove(): void;
}

interface RowMenuItem {
  readonly label: MessageKey;
  readonly icon: string;
  readonly select: () => void;
  readonly disabled?: boolean;
  readonly shortcut?: string;
  readonly warning?: boolean;
}

/** Creates the action menu shared by rows in one plan editor. */
export function createResearchRowMenu(t: Translate) {
  let current: Menu | undefined;
  const close = (): void => {
    current?.hide();
    current = undefined;
  };
  return {
    close,
    open(button: HTMLButtonElement, actions: RowMenuActions): void {
      close();
      const { position, stageSize } = actions;
      button.focus({ preventScroll: true });
      current = showDropdownMenu(
        button,
        (menu) => {
          menu.onHide(() => {
            if (current === menu) current = undefined;
          });
          const add = ({ label, icon, select, disabled, shortcut, warning }: RowMenuItem): void => {
            menu.addItem((item) => {
              const name = t(label);
              item.setTitle(shortcut ? shortcutTitle(button.ownerDocument, name, shortcut) : name);
              item.setIcon(icon);
              if (warning) item.setWarning(true);
              if (disabled) item.setDisabled(true);
              else
                item.onClick(() => {
                  close();
                  if (!button.isConnected) return;
                  button.focus({ preventScroll: true });
                  select();
                });
            });
          };
          add({
            label: "chat.deepResearch.editor.moveUp",
            icon: "arrow-up",
            shortcut: "Alt+↑",
            disabled: position === 0,
            select: () => actions.move(position - 1),
          });
          add({
            label: "chat.deepResearch.editor.moveDown",
            icon: "arrow-down",
            shortcut: "Alt+↓",
            disabled: position === stageSize - 1,
            select: () => actions.move(position + 1),
          });
          add({
            label: "chat.deepResearch.editor.moveFirst",
            icon: "arrow-up-to-line",
            disabled: position === 0,
            select: () => actions.move(0),
          });
          menu.addSeparator();
          add({
            label: "chat.deepResearch.editor.runAfter",
            icon: "corner-down-right",
            disabled: !actions.canPickSource,
            select: actions.openSources,
          });
          add({
            label: "chat.deepResearch.editor.runNow",
            icon: "zap",
            disabled: !actions.hasSources,
            select: actions.clearSources,
          });
          menu.addSeparator();
          add({
            label: actions.enabled
              ? "chat.deepResearch.editor.disable"
              : "chat.deepResearch.editor.enable",
            icon: actions.enabled ? "pause" : "play",
            disabled: !actions.saved,
            select: actions.toggleEnabled,
          });
          add({
            label: "chat.deepResearch.editor.delete",
            icon: "trash-2",
            warning: true,
            select: actions.remove,
          });
        },
        "attest-research-editor__menu",
      );
    },
  };
}

function shortcutTitle(doc: Document, name: string, shortcut: string): DocumentFragment {
  const title = doc.createDocumentFragment();
  const label = doc.createElement("span");
  label.textContent = name;
  const hint = doc.createElement("span");
  hint.className = "attest-research-editor__menu-shortcut";
  hint.dir = "ltr";
  hint.textContent = shortcut;
  title.append(label, hint);
  return title;
}
