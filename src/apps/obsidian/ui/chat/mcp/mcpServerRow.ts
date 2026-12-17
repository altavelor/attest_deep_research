import {
  isMcpItemAllowed,
  mcpItemKey,
  mcpTransportAvailable,
  summarizeMcpAccess,
  type ChatMcpServer,
  type McpCatalogSnapshot,
  type McpItemKind,
  type McpLaunchCheck,
  type McpModelAccess,
  type McpServerProfile,
} from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { mcpErrorText } from "@apps/obsidian/ui/shared/mcpErrorText";

const SHOWN_ITEMS = 10;

export interface McpServerRowContext {
  t: Translate;
  desktop: boolean;
  launchAllowed?: McpLaunchCheck;
  checking: boolean;
  modelToolless: boolean;
  onToggle(enabled: boolean): void;
  onRefresh(): void;
}

/** Renders one server of the chat: name, tags, status line, the chat switch, refresh and the read-only catalog. */
export function renderMcpServerRow(
  listEl: HTMLElement,
  server: ChatMcpServer,
  ctx: McpServerRowContext,
): void {
  const { t } = ctx;
  const { profile } = server;
  const available = mcpTransportAvailable(profile.transport.kind, ctx.desktop);
  const rowEl = listEl.createDiv({ cls: "attest-mcp-chat__server" });
  rowEl.dataset.serverId = profile.id;
  const headEl = rowEl.createDiv({ cls: "attest-mcp-chat__server-head" });
  const infoEl = headEl.createDiv({ cls: "attest-mcp-chat__server-info" });
  const titleEl = infoEl.createDiv({ cls: "attest-mcp-chat__server-title" });
  titleEl.createSpan({ cls: "attest-mcp-chat__server-name", text: profile.name });
  titleEl.createSpan({
    cls: "attest-mcp-chat__tag",
    text: t(
      profile.transport.kind === "stdio" ? "mcp.settings.tag.stdio" : "mcp.settings.tag.http",
    ),
  });
  if (server.overridden) {
    titleEl.createSpan({
      cls: "attest-mcp-chat__tag attest-mcp-chat__tag--overridden",
      text: t("mcp.chatModal.overridden"),
    });
  }
  const confirmed = launchConfirmed(ctx, profile);
  const failing =
    server.enabled &&
    !ctx.checking &&
    (!available || !confirmed || !!profile.lastCheckError || profile.catalogStale === true);
  infoEl.createDiv({
    cls: `attest-mcp-chat__status${failing ? " is-error" : ""}`,
    text: mcpServerStatus(server, ctx, available),
  });

  const refreshEl = headEl.createEl("button", {
    cls: "attest-mcp-chat__refresh",
    text: t("mcp.chatModal.refresh"),
    attr: { type: "button" },
  });
  refreshEl.disabled = ctx.checking || !available || !confirmed;
  refreshEl.addEventListener("click", () => ctx.onRefresh());

  const switchEl = headEl.createEl("button", {
    cls: `attest-mcp-chat__switch${server.enabled ? " is-enabled" : ""}`,
    attr: {
      type: "button",
      role: "switch",
      "aria-checked": String(server.enabled),
      "aria-label": t("mcp.chatModal.switch", { name: profile.name }),
    },
  });
  switchEl.disabled = !available;
  switchEl.addEventListener("click", () => ctx.onToggle(!server.enabled));

  if (server.enabled && profile.catalog) {
    renderCatalog(rowEl, profile.catalog, profile.modelAccess, t);
  }
}

/** Builds the status line of a server row from its check state, platform support and chat state. */
export function mcpServerStatus(
  server: ChatMcpServer,
  ctx: Pick<McpServerRowContext, "t" | "checking" | "modelToolless" | "launchAllowed">,
  available: boolean,
): string {
  const { t } = ctx;
  const { profile } = server;
  const main = ctx.checking
    ? t("mcp.settings.status.checking")
    : !available
      ? t("mcp.settings.status.desktopOnly")
      : !launchConfirmed(ctx, profile)
        ? t("mcp.settings.status.launchUnconfirmed")
        : !server.enabled
          ? t(server.overridden ? "mcp.chatModal.status.offInChat" : "mcp.chatModal.status.off")
          : profile.lastCheckError
            ? t("mcp.chatModal.status.error", {
                message: mcpErrorText(t, profile.lastCheckError.code),
              })
            : ctx.modelToolless
              ? t("mcp.chatModal.status.toolless")
              : profile.catalogStale
                ? t("mcp.settings.status.stale")
                : profile.catalog
                  ? connectedText(t, server)
                  : t("mcp.chatModal.status.unchecked");
  if (!server.overridden) return main;
  const byDefault = t(
    profile.enabledByDefault ? "mcp.chatModal.status.defaultOn" : "mcp.chatModal.status.defaultOff",
  );
  return `${main} · ${byDefault}`;
}

function launchConfirmed(
  ctx: Pick<McpServerRowContext, "launchAllowed">,
  profile: McpServerProfile,
): boolean {
  return profile.transport.kind !== "stdio" || ctx.launchAllowed?.(profile) !== false;
}

function connectedText(t: Translate, server: ChatMcpServer): string {
  const summary = summarizeMcpAccess(server.profile);
  return t("mcp.chatModal.status.connected", {
    tools: summary.tool.allowed,
    prompts: summary.prompt.allowed,
    resources: summary.resource.allowed,
  });
}

function renderCatalog(
  rowEl: HTMLElement,
  catalog: McpCatalogSnapshot,
  access: McpModelAccess,
  t: Translate,
): void {
  const detailsEl = rowEl.createEl("details", { cls: "attest-mcp-chat__catalog" });
  detailsEl.createEl("summary", { text: t("mcp.chatModal.catalog.summary") });
  renderGroup(detailsEl, t("mcp.chatModal.catalog.tools"), [["tool", catalog.tools]], access, t);
  renderGroup(
    detailsEl,
    t("mcp.chatModal.catalog.other"),
    [
      ["prompt", catalog.prompts],
      ["resource", catalog.resources],
    ],
    access,
    t,
  );
}

type CatalogItem = McpCatalogSnapshot["tools" | "prompts" | "resources"][number];

function renderGroup(
  parentEl: HTMLElement,
  heading: string,
  kinds: [McpItemKind, readonly CatalogItem[]][],
  access: McpModelAccess,
  t: Translate,
): void {
  if (kinds.every(([, items]) => items.length === 0)) return;
  const groupEl = parentEl.createDiv({ cls: "attest-mcp-chat__group" });
  groupEl.createDiv({ cls: "attest-mcp-chat__group-title", text: heading });
  const listEl = groupEl.createEl("ul", { cls: "attest-mcp-chat__items" });
  for (const [kind, items] of kinds) {
    for (const item of items.slice(0, SHOWN_ITEMS)) {
      const itemEl = listEl.createEl("li", { cls: "attest-mcp-chat__item" });
      itemEl.createSpan({ cls: "attest-mcp-chat__item-name", text: item.name });
      if (item.description) {
        itemEl.createSpan({ cls: "attest-mcp-chat__item-desc", text: item.description });
      }
      if (!isMcpItemAllowed(access, kind, mcpItemKey(kind, item))) {
        itemEl.addClass("is-denied");
        itemEl.createSpan({
          cls: "attest-mcp-chat__item-denied",
          text: t("mcp.chatModal.catalog.denied"),
        });
      }
    }
    if (items.length > SHOWN_ITEMS) {
      listEl.createEl("li", {
        cls: "attest-mcp-chat__item attest-mcp-chat__item--more",
        text: t("mcp.chatModal.catalog.more", { count: items.length - SHOWN_ITEMS }),
      });
    }
  }
}
