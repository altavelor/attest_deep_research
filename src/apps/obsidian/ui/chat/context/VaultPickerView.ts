import { setIcon, type TFile } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { isFolderAttachmentPath } from "./attachmentPaths";

interface TreeFolder {
  path: string;
  name: string;
  folders: TreeFolder[];
  files: string[];

  totalFiles: number;
}

export interface VaultPickerOptions {
  files: TFile[];
  selectedPaths: string[];
  t: Translate;
  onChange(paths: string[]): void;
}

export interface VaultPicker {
  selectedPaths(): string[];
  dispose(): void;
}

/**
 * Vault file tree with checkboxes on both folders and files. Checking a folder
 * attaches the folder itself (stored as "path/"), covering everything inside;
 * covered rows render checked and disabled.
 */
export function renderVaultPicker(
  container: HTMLElement,
  options: VaultPickerOptions,
): VaultPicker {
  const picker = new VaultPickerView(options);
  picker.render(container);
  return {
    selectedPaths: () => picker.paths(),
    dispose: () => container.empty(),
  };
}

class VaultPickerView {
  private readonly selected: Set<string>;
  private readonly expandedFolders = new Set<string>();
  private listEl: HTMLElement | null = null;
  private query = "";
  private readonly tree: TreeFolder;

  constructor(private readonly options: VaultPickerOptions) {
    this.selected = new Set(options.selectedPaths);
    this.tree = buildTree(options.files.map((file) => file.path));
    for (const path of this.selected) {
      for (const ancestor of ancestorFolders(path)) {
        this.expandedFolders.add(ancestor);
      }
    }
  }

  paths(): string[] {
    return Array.from(this.selected).sort();
  }

  render(container: HTMLElement): void {
    const t = this.options.t;
    const search = container.createEl("input", {
      cls: "attest-context-picker__search",
      attr: {
        type: "search",
        placeholder: t("chat.contextPicker.filter"),
        "aria-label": t("chat.contextPicker.filter"),
      },
    });
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      this.renderList();
    });

    this.listEl = container.createDiv({ cls: "attest-context-picker__list" });
    this.renderList();
  }

  private renderList(): void {
    if (!this.listEl) {
      return;
    }
    this.listEl.empty();

    if (this.query) {
      this.renderFilteredList(this.listEl);
      return;
    }
    this.renderFolder(this.listEl, this.tree, 0);
  }

  /** Search keeps the pre-tree flat behavior: matching file paths only. */
  private renderFilteredList(containerEl: HTMLElement): void {
    const matches = this.options.files.filter((file) =>
      file.path.toLowerCase().includes(this.query),
    );
    for (const file of matches.slice(0, 250)) {
      this.renderFileRow(containerEl, file.path, 0);
    }
  }

  private renderFolder(containerEl: HTMLElement, folder: TreeFolder, depth: number): void {
    for (const child of folder.folders) {
      const row = containerEl.createDiv({ cls: "attest-context-picker__row" });
      row.style.setProperty("--picker-depth", String(depth));

      const expanded = this.expandedFolders.has(child.path);
      const toggle = row.createEl("button", {
        cls: "clickable-icon attest-context-picker__toggle",
        attr: {
          type: "button",
          "aria-label": expanded
            ? this.options.t("chat.contextPicker.collapse", { name: child.name })
            : this.options.t("chat.contextPicker.expand", { name: child.name }),
        },
      });
      setIcon(toggle, expanded ? "chevron-down" : "chevron-right");
      toggle.addEventListener("click", () => {
        if (expanded) {
          this.expandedFolders.delete(child.path);
        } else {
          this.expandedFolders.add(child.path);
        }
        this.renderList();
      });

      const label = row.createEl("label", {
        cls: "attest-context-picker__item attest-context-picker__item--folder",
      });
      const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
      const covered = this.isCoveredByFolder(child.path);
      checkbox.checked = covered || this.selected.has(child.path);
      checkbox.disabled = covered;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          this.selectFolder(child.path);
        } else {
          this.selected.delete(child.path);
        }
        this.options.onChange(this.paths());
        this.renderList();
      });
      setIcon(label.createSpan({ cls: "attest-context-picker__icon" }), "folder");
      label.createSpan({ text: child.name });
      label.createSpan({
        cls: "attest-context-picker__count",
        text: String(child.totalFiles),
      });

      if (expanded) {
        this.renderFolder(containerEl, child, depth + 1);
      }
    }

    for (const filePath of folder.files) {
      this.renderFileRow(containerEl, filePath, depth);
    }
  }

  private renderFileRow(containerEl: HTMLElement, filePath: string, depth: number): void {
    const row = containerEl.createDiv({ cls: "attest-context-picker__row" });
    row.style.setProperty("--picker-depth", String(depth));
    row.createSpan({ cls: "attest-context-picker__toggle-spacer" });

    const label = row.createEl("label", { cls: "attest-context-picker__item" });
    const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
    const covered = this.isCoveredByFolder(filePath);
    checkbox.checked = covered || this.selected.has(filePath);
    checkbox.disabled = covered;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        this.selected.add(filePath);
      } else {
        this.selected.delete(filePath);
      }
      this.options.onChange(this.paths());
    });
    setIcon(label.createSpan({ cls: "attest-context-picker__icon" }), "file-text");
    label.createSpan({ text: this.query ? filePath : baseName(filePath) });
  }

  /** Selecting a folder subsumes any previously selected descendants. */
  private selectFolder(folderPath: string): void {
    for (const selected of Array.from(this.selected)) {
      if (selected !== folderPath && selected.startsWith(folderPath)) {
        this.selected.delete(selected);
      }
    }
    this.selected.add(folderPath);
    this.expandedFolders.add(folderPath);
  }

  private isCoveredByFolder(path: string): boolean {
    for (const selected of this.selected) {
      if (isFolderAttachmentPath(selected) && path !== selected && path.startsWith(selected)) {
        return true;
      }
    }
    return false;
  }
}

function buildTree(filePaths: readonly string[]): TreeFolder {
  const root: TreeFolder = { path: "", name: "", folders: [], files: [], totalFiles: 0 };
  const folderIndex = new Map<string, TreeFolder>([["", root]]);

  const folderFor = (folderPath: string): TreeFolder => {
    const existing = folderIndex.get(folderPath);
    if (existing) {
      return existing;
    }
    const trimmed = folderPath.replace(/\/$/, "");
    const parentPath = trimmed.includes("/")
      ? `${trimmed.slice(0, trimmed.lastIndexOf("/"))}/`
      : "";
    const node: TreeFolder = {
      path: folderPath,
      name: trimmed.slice(trimmed.lastIndexOf("/") + 1),
      folders: [],
      files: [],
      totalFiles: 0,
    };
    folderIndex.set(folderPath, node);
    folderFor(parentPath).folders.push(node);
    return node;
  };

  for (const filePath of [...filePaths].sort((left, right) => left.localeCompare(right))) {
    const lastSlash = filePath.lastIndexOf("/");
    const parent = folderFor(lastSlash === -1 ? "" : `${filePath.slice(0, lastSlash)}/`);
    parent.files.push(filePath);
    for (const ancestor of ["", ...ancestorFolders(filePath)]) {
      const node = folderIndex.get(ancestor);
      if (node) {
        node.totalFiles += 1;
      }
    }
  }

  sortFolders(root);
  return root;
}

/** All ancestor folder paths of a path, each with a trailing "/". */
function ancestorFolders(path: string): string[] {
  const ancestors: string[] = [];
  const segments = path.replace(/\/$/, "").split("/");
  for (let index = 1; index < segments.length; index += 1) {
    ancestors.push(`${segments.slice(0, index).join("/")}/`);
  }
  return ancestors;
}

function sortFolders(folder: TreeFolder): void {
  folder.folders.sort((left, right) => left.name.localeCompare(right.name));
  for (const child of folder.folders) {
    sortFolders(child);
  }
}

function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}
