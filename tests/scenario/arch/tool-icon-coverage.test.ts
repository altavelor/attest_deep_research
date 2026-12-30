import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { WORKFLOW_ICON_SHAPES } from "@apps/obsidian/ui/chat/workflow/workflowIcons";
import { TOOL_ICON_KEYS } from "@core/agent";

describe("tool icon coverage", () => {
  it("gives every declared tool an icon key", () => {
    const source = readFileSync(resolve("src/core/agent/toolNames.ts"), "utf8");
    const tools = [...source.matchAll(/export\s+const\s+\w+_TOOL\s*=\s*"([^"]+)"\s*;/g)].map(
      (match) => match[1]!,
    );

    expect(tools.length).toBeGreaterThan(20);
    expect(tools.filter((name) => !Object.hasOwn(TOOL_ICON_KEYS, name))).toEqual([]);
  });

  it("gives every tool icon key a shape and keeps all shape lists nonempty", () => {
    const keys = Object.keys(WORKFLOW_ICON_SHAPES);
    const missing = [...new Set(Object.values(TOOL_ICON_KEYS))].filter(
      (key) => !keys.includes(key),
    );
    const empty = Object.entries(WORKFLOW_ICON_SHAPES)
      .filter(([, shapes]) => shapes.length === 0)
      .map(([key]) => key);

    expect(missing).toEqual([]);
    expect(empty).toEqual([]);
  });
});
