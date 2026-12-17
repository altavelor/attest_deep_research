import type { McpCatalogSnapshot } from "./catalog";

/**
 * Tells whether a fresh catalog changed or removed an item the previous catalog
 * already listed: its hints, title, description, input schema or arguments.
 * Newly added items do not count, so remembered permissions stay valid for them.
 */
export function mcpCatalogItemsChanged(
  previous: McpCatalogSnapshot | undefined,
  next: McpCatalogSnapshot,
): boolean {
  if (!previous) return false;
  const signatures = (catalog: McpCatalogSnapshot) =>
    new Map<string, string>([
      ...catalog.tools.map(
        (tool) =>
          [
            `tool:${tool.name}`,
            JSON.stringify([
              tool.readOnlyHint,
              tool.destructiveHint,
              tool.title,
              tool.description,
              tool.inputSchema,
            ]),
          ] as const,
      ),
      ...catalog.prompts.map(
        (prompt) =>
          [
            `prompt:${prompt.name}`,
            JSON.stringify([prompt.title, prompt.description, prompt.arguments]),
          ] as const,
      ),
      ...catalog.resources.map(
        (resource) =>
          [
            `resource:${resource.uri}`,
            JSON.stringify([
              resource.name,
              resource.title,
              resource.description,
              resource.mimeType,
            ]),
          ] as const,
      ),
    ]);
  const fresh = signatures(next);
  for (const [key, signature] of signatures(previous)) {
    if (fresh.get(key) !== signature) return true;
  }
  return false;
}
