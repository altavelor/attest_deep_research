import {
  mcpTransportAvailable,
  summarizeMcpAccess,
  type ChatMcpServer,
  type McpLaunchCheck,
  type McpServerProfile,
} from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { mcpErrorText } from "@apps/obsidian/ui/shared/mcpErrorText";
import { renderMcpDisclosureRow } from "./mcpDisclosure";
import { renderMcpServerCatalog } from "./mcpServerCatalog";

export interface McpServerRowContext {
  t: Translate;
  desktop: boolean;
  launchAllowed?: McpLaunchCheck;
  checking: boolean;
  modelToolless: boolean;
  expanded: Set<string>;
  onToggle(enabled: boolean): void;
  onRefresh(): void;
}

/** Renders one server of the chat: number, name, tags, status line, refresh, the chat switch and the read-only catalog behind the row. */
export function renderMcpServerRow(
  listEl: HTMLElement,
  server: ChatMcpServer,
  number: number,
  ctx: McpServerRowContext,
): void {
  const { t } = ctx;
  const { profile } = server;
  const available = mcpTransportAvailable(profile.transport.kind, ctx.desktop);
  const rowEl = listEl.createDiv({ cls: "attest-mcp-chat__server" });
  rowEl.dataset.serverId = profile.id;
  const confirmed = launchConfirmed(ctx, profile);
  const failing =
    server.enabled &&
    !ctx.checking &&
    (!available || !confirmed || !!profile.lastCheckError || profile.catalogStale === true);
  const catalog = server.enabled ? profile.catalog : undefined;
  const { headEl, appendChevron } = renderMcpDisclosureRow(rowEl, {
    number,
    key: profile.id,
    expanded: ctx.expanded,
    ...(catalog
      ? {
          fillDetails: (detailsEl: HTMLElement) =>
            renderMcpServerCatalog(detailsEl, profile, catalog, ctx.expanded, t),
        }
      : {}),
    fillSummary: (summaryEl) => {
      const titleEl = summaryEl.createSpan({ cls: "attest-mcp-chat__title" });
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
      summaryEl.createSpan({
        cls: `attest-mcp-chat__status${failing ? " is-error" : ""}`,
        text: mcpServerStatus(server, ctx, available),
      });
    },
  });
  headEl.addClass("attest-mcp-chat__server-head");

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
  appendChevron();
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
