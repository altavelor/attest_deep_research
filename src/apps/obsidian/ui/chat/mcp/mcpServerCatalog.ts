import {
  describeMcpSchema,
  isMcpItemAllowed,
  mcpItemKey,
  type McpCatalogSnapshot,
  type McpItemKind,
  type McpServerProfile,
} from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { renderMcpParameterTable } from "@apps/obsidian/ui/shared/mcpParameterTable";
import { renderMcpDisclosureRow } from "./mcpDisclosure";

type CatalogItem = McpCatalogSnapshot["tools" | "prompts" | "resources"][number];

/** Renders every tool, skill and resource of a server's catalog as read-only disclosure rows. */
export function renderMcpServerCatalog(
  parentEl: HTMLElement,
  profile: McpServerProfile,
  catalog: McpCatalogSnapshot,
  expanded: Set<string>,
  t: Translate,
): void {
  const groups: [string, [McpItemKind, CatalogItem][]][] = [
    [t("mcp.chatModal.catalog.tools"), catalog.tools.map((item) => ["tool", item])],
    [
      t("mcp.chatModal.catalog.other"),
      [
        ...catalog.prompts.map((item): [McpItemKind, CatalogItem] => ["prompt", item]),
        ...catalog.resources.map((item): [McpItemKind, CatalogItem] => ["resource", item]),
      ],
    ],
  ];
  for (const [heading, items] of groups) {
    if (items.length === 0) continue;
    const groupEl = parentEl.createDiv({ cls: "attest-mcp-chat__group" });
    groupEl.createDiv({
      cls: "attest-mcp-chat__group-title",
      text: `${heading} · ${items.length}`,
    });
    const listEl = groupEl.createDiv({ cls: "attest-mcp-chat__list" });
    items.forEach(([kind, item], index) => {
      renderItem(listEl, profile, kind, item, index + 1, expanded, t);
    });
  }
}

function renderItem(
  listEl: HTMLElement,
  profile: McpServerProfile,
  kind: McpItemKind,
  item: CatalogItem,
  number: number,
  expanded: Set<string>,
  t: Translate,
): void {
  const key = mcpItemKey(kind, item);
  const denied = !isMcpItemAllowed(profile.modelAccess, kind, key);
  const rowEl = listEl.createDiv({
    cls: `attest-mcp-chat__item${denied ? " is-denied" : ""}`,
  });
  const { description } = item;
  const parameters = "inputSchema" in item ? describeMcpSchema(item.inputSchema) : [];
  const fillDetails = (detailsEl: HTMLElement) => {
    if (description) {
      detailsEl.createDiv({
        cls: "attest-mcp-chat__item-text",
        text: description,
        attr: { dir: "auto" },
      });
    }
    if (parameters.length > 0) renderMcpParameterTable(detailsEl, parameters, t);
  };
  renderMcpDisclosureRow(rowEl, {
    number,
    key: JSON.stringify([profile.id, kind, key]),
    expanded,
    ...(description || parameters.length > 0 ? { fillDetails } : {}),
    fillSummary: (summaryEl) => {
      const titleEl = summaryEl.createSpan({ cls: "attest-mcp-chat__title" });
      titleEl.createSpan({ cls: "attest-mcp-chat__item-name", text: item.name });
      if (denied) {
        titleEl.createSpan({
          cls: "attest-mcp-chat__item-denied",
          text: t("mcp.chatModal.catalog.denied"),
        });
      }
      if (description) {
        summaryEl.createSpan({
          cls: "attest-mcp-chat__item-desc",
          text: description,
          attr: { dir: "auto" },
        });
      }
    },
  }).appendChevron();
}
