import {
  mcpTransportFingerprint,
  pruneMcpModelAccess,
  type McpCatalogSnapshot,
  type McpCheckError,
  type McpModelAccess,
  type McpServerProfile,
} from "@core/mcp";

export interface McpWindowCatalogState {
  access: McpModelAccess;
  accessTouched: boolean;
  displayedCatalog?: McpCatalogSnapshot;
  windowCheck?: { catalog?: McpCatalogSnapshot; error?: McpCheckError; fingerprint?: string };
}

/**
 * Puts the catalog, check error, outdated mark and model access onto a profile
 * built from the form. Without a check in the window the stored record is the
 * basis, so a check from the list that ended meanwhile survives; denials are
 * pruned only against a catalog the window showed for the saved transport.
 */
export function applyMcpWindowCatalog(
  built: McpServerProfile,
  state: McpWindowCatalogState,
  stored?: McpServerProfile,
): McpServerProfile {
  const { catalog: _catalog, catalogStale: _stale, lastCheckError: _error, ...rest } = built;
  const fingerprint = mcpTransportFingerprint(built.transport);
  const check = state.windowCheck;
  const catalog = check?.catalog ?? stored?.catalog;
  const lastCheckError = check ? check.error : stored?.lastCheckError;
  const stale =
    catalog !== undefined &&
    (check?.fingerprint !== undefined
      ? check.fingerprint !== fingerprint
      : stored !== undefined &&
        (stored.catalogStale === true ||
          mcpTransportFingerprint(stored.transport) !== fingerprint));
  const prune =
    catalog !== undefined &&
    (check?.fingerprint === fingerprint ||
      (state.accessTouched && !stale && catalog.checkedAt === state.displayedCatalog?.checkedAt));
  return {
    ...rest,
    modelAccess: prune ? pruneMcpModelAccess(state.access, catalog) : state.access,
    ...(catalog ? { catalog } : {}),
    ...(stale ? { catalogStale: true } : {}),
    ...(lastCheckError ? { lastCheckError } : {}),
  };
}
