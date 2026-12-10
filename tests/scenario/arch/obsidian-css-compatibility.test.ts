import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readStyleModules } from "../../support/readStyles";

const REPORT_STYLESHEETS = [
  "src/apps/obsidian/ui/diagnostics/view/report.css",
  "src/apps/obsidian/ui/diagnostics/view/chat/chat.css",
];

describe("Obsidian CSS compatibility", () => {
  it("avoids declarations and selectors rejected by the plugin validator", () => {
    for (const { file, css } of readStyleModules()) {
      expect(css, file).not.toMatch(/!important\b/);
      expect(css, file).not.toMatch(/:has\s*\(/);
      expect(css, file).not.toMatch(/\bcolumn-gap\s*:/);
      expect(css, file).not.toMatch(/\bclip-path\s*:/);
    }
  });

  it("scopes every selector of the diagnostic report stylesheets under .dr-root", () => {
    const selectors = REPORT_STYLESHEETS.flatMap((file) =>
      readFileSync(resolve(file), "utf8")
        .replace(/\{[^{}]*\}/g, ";")
        .split(/[{};]/)
        .map((part) => part.trim())
        .filter((part) => part !== "" && !part.startsWith("@"))
        .flatMap((part) => part.split(","))
        .map((selector) => selector.trim()),
    );

    expect(selectors.length).toBeGreaterThan(50);
    expect(selectors.filter((selector) => !selector.includes(".dr-root"))).toEqual([]);
  });
});
