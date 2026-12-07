import { Menu, setIcon } from "obsidian";

export interface DropdownItem {
  id: string;
  name: string;
  description?: string;
}

export interface MenuDropdownHandle {
  el: HTMLButtonElement;
  setValue(id: string): void;
  setDisabled(disabled: boolean): void;

  setItemDisabled(id: string, reason: string | undefined): void;
}

const MENU_CLASS = "attest-chat__menu";

/** Creates a compact label-and-caret button backed by an Obsidian DOM menu. */
export function createMenuDropdown(
  parentEl: HTMLElement,
  config: {
    cls: string;
    ariaLabel: string;
    placeholder: string;
    items: DropdownItem[];
    initialId: string;
    onSelect(id: string): void;
    menuCls?: string;
    buttonLabel?(id: string): { full: string; text: string; short: string };
  },
): MenuDropdownHandle {
  const wrapEl = parentEl.createSpan({ cls: "attest-chat__dropdown-wrap" });
  const buttonEl = wrapEl.createEl("button", {
    cls: `attest-chat__dropdown ${config.cls}`,
    attr: { type: "button", "aria-label": config.ariaLabel, "aria-haspopup": "menu" },
  });
  const valueEl = buttonEl.createSpan({ cls: "attest-chat__dropdown-value" });
  const shortEl = config.buttonLabel
    ? buttonEl.createSpan({
        cls: "attest-chat__dropdown-value--short",
        attr: { "aria-hidden": "true" },
      })
    : null;
  const caretEl = buttonEl.createSpan({ cls: "attest-chat__dropdown-caret" });
  setIcon(caretEl, "chevron-down");

  let currentId = config.initialId;
  const disabledReasons = new Map<string, string>();
  const renderLabel = (): void => {
    const label = config.buttonLabel?.(currentId);
    if (label && shortEl) {
      valueEl.setText(label.text);
      shortEl.setText(label.short);
      buttonEl.setAttr("aria-label", label.full);
      buttonEl.setAttr("title", label.full);
      return;
    }
    const found = config.items.find((item) => item.id === currentId);
    valueEl.setText(found ? found.name : config.placeholder);
    buttonEl.setAttr("title", found ? found.name : config.placeholder);
  };
  renderLabel();

  buttonEl.addEventListener("click", () => {
    if (buttonEl.disabled) return;
    const menu = prepareMenu(new Menu(), config.menuCls);
    for (const item of config.items) {
      const reason = disabledReasons.get(item.id);
      menu.addItem((entry) => {
        entry
          .setTitle(dropdownItemTitle(buttonEl.ownerDocument, item, reason))
          .setChecked(item.id === currentId);
        if (reason) {
          entry.setDisabled(true);
          return;
        }
        entry.onClick(() => {
          currentId = item.id;
          renderLabel();
          config.onSelect(item.id);
        });
      });
    }
    const rect = buttonEl.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
    decorateShownMenu(menu, buttonEl.ownerDocument, config.menuCls);
  });

  return {
    el: buttonEl,
    setValue: (id) => {
      currentId = id;
      renderLabel();
    },
    setDisabled: (disabled) => {
      buttonEl.disabled = disabled;
    },
    setItemDisabled: (id, reason) => {
      if (reason) {
        disabledReasons.set(id, reason);
      } else {
        disabledReasons.delete(id);
      }
    },
  };
}

/** Builds a text-only menu title with an optional description on its own line. */
function dropdownItemTitle(
  ownerDocument: Document,
  item: DropdownItem,
  reason: string | undefined,
): string | DocumentFragment {
  const name = reason ? `${item.name} — ${reason}` : item.name;
  if (!item.description) return name;
  const fragment = ownerDocument.createDocumentFragment();
  const title = ownerDocument.createElement("span");
  title.textContent = name;
  const description = ownerDocument.createElement("span");
  description.className = "attest-chat__research-menu-description";
  description.textContent = item.description;
  fragment.append(title, description);
  return fragment;
}

export function showDropdownMenu(
  buttonEl: HTMLElement,
  configure: (menu: Menu) => void,
  menuCls?: string,
): Menu {
  const menu = prepareMenu(new Menu(), menuCls);
  configure(menu);
  const rect = buttonEl.getBoundingClientRect();
  menu.showAtPosition({ x: rect.left, y: rect.bottom }, buttonEl.ownerDocument);
  decorateShownMenu(menu, buttonEl.ownerDocument, menuCls);
  return menu;
}

/**
 * Styles the menu before it is placed. The width caps live in these classes, so
 * adding them after the menu is shown lets it be positioned against its
 * unconstrained width and land away from the button that opened it.
 */
function prepareMenu(menu: Menu, extraCls?: string): Menu {
  menu.setUseNativeMenu(false);
  decorateMenuEl((menu as unknown as { dom?: HTMLElement }).dom, extraCls);
  return menu;
}

function decorateShownMenu(menu: Menu, ownerDocument: Document, extraCls?: string): void {
  decorateMenuEl(
    (menu as unknown as { dom?: HTMLElement }).dom ??
      (Array.from(ownerDocument.querySelectorAll(".menu")).pop() as HTMLElement | undefined),
    extraCls,
  );
}

function decorateMenuEl(menuEl: HTMLElement | undefined, extraCls?: string): void {
  menuEl?.addClass(MENU_CLASS);
  if (extraCls) {
    menuEl?.addClass(extraCls);
  }
}
