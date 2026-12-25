import { Modal, type TFile } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { AttachedFileRef } from "@core/chat/attachedFile";
import type { TextDirection } from "@core/i18n";
import { isImageFile, renderDiskFiles, type DiskFiles } from "./DiskFilesView";
import { renderVaultPicker, type VaultPicker } from "./VaultPickerView";

export interface AddToRequestResult {
  vaultPaths: string[];
  diskFiles: File[];
  images: File[];
  dropDiskFiles: string[];
}

export interface AddToRequestOptions {
  files: TFile[];
  selectedPaths: string[];
  diskFiles: readonly AttachedFileRef[];
  images: { allowed: boolean; reason: string };
  t: Translate;
  getDirection?(): TextDirection;
  onSubmit(result: AddToRequestResult): void;
}

type Tab = "vault" | "computer";

const TABS: readonly Tab[] = ["vault", "computer"];

/** The window behind the composer's add button: the vault tree and the files of this computer. */
export class AddToRequestModal extends Modal {
  private vault: VaultPicker | null = null;
  private disk: DiskFiles | null = null;
  private dropped: string[] = [];

  constructor(
    app: ConstructorParameters<typeof Modal>[0],
    private readonly options: AddToRequestOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    const { t } = this.options;
    this.modalEl.setAttr("dir", this.options.getDirection?.() ?? "ltr");
    this.titleEl.setText(t("chat.addToRequest.title"));
    this.contentEl.empty();
    this.contentEl.addClass("attest-context-picker");
    this.dropped = [];

    const tabList = this.contentEl.createDiv({
      cls: "attest-add-to-request__tabs",
      attr: { role: "tablist" },
    });
    const tabs = TABS.map((tab) => ({
      tab,
      button: tabList.createEl("button", {
        cls: "attest-add-to-request__tab",
        text: t(`chat.addToRequest.tab.${tab}`),
        attr: { type: "button", role: "tab" },
      }),
      panel: this.contentEl.createDiv({
        cls: "attest-add-to-request__panel",
        attr: { role: "tabpanel" },
      }),
    }));
    const show = (shown: Tab): void => {
      for (const { tab, button, panel } of tabs) {
        button.setAttr("aria-selected", String(tab === shown));
        button.toggleClass("is-active", tab === shown);
        panel.toggleClass("is-hidden", tab !== shown);
      }
    };
    for (const { tab, button } of tabs) button.addEventListener("click", () => show(tab));
    const [vaultPanel, diskPanel] = tabs.map(({ panel }) => panel);
    this.vault = renderVaultPicker(vaultPanel, {
      files: this.options.files,
      selectedPaths: this.options.selectedPaths,
      t,
      onChange: () => undefined,
    });
    this.disk = renderDiskFiles(diskPanel, {
      attached: this.options.diskFiles,
      images: this.options.images,
      t,
      onDrop: (paths) => {
        this.dropped = paths;
      },
    });
    show("vault");
    this.renderActions();
  }

  onClose(): void {
    this.vault?.dispose();
    this.disk?.dispose();
    this.vault = null;
    this.disk = null;
    this.contentEl.empty();
  }

  private renderActions(): void {
    const { t } = this.options;
    const actions = this.contentEl.createDiv({ cls: "attest-context-picker__actions" });
    const cancel = actions.createEl("button", {
      text: t("common.cancel"),
      attr: { type: "button" },
    });
    cancel.addEventListener("click", () => this.close());
    const apply = actions.createEl("button", {
      cls: "mod-cta",
      text: t("chat.contextPicker.attach"),
      attr: { type: "button" },
    });
    apply.addEventListener("click", () => {
      const chosen = this.disk?.files() ?? [];
      this.options.onSubmit({
        vaultPaths: this.vault?.selectedPaths() ?? [],
        diskFiles: chosen.filter((file) => !isImageFile(file)),
        images: chosen.filter(isImageFile),
        dropDiskFiles: this.dropped,
      });
      this.close();
    });
  }
}
