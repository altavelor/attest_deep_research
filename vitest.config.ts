import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vitest/config";

const CSS_TEXT_PREFIX = "\0css-text:";
const CSS_TEXT_SUFFIX = ".js";

const cssAsText: Plugin = {
  name: "css-as-text",
  enforce: "pre",
  async resolveId(source, importer, options) {
    if (!source.endsWith(".css") || !importer) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    return resolved ? `${CSS_TEXT_PREFIX}${resolved.id}${CSS_TEXT_SUFFIX}` : null;
  },
  load(id) {
    if (!id.startsWith(CSS_TEXT_PREFIX)) return null;
    const file = id.slice(CSS_TEXT_PREFIX.length, -CSS_TEXT_SUFFIX.length);
    return `export default ${JSON.stringify(readFileSync(file, "utf8"))};`;
  },
};

export default defineConfig({
  plugins: [cssAsText],
  resolve: {
    alias: {
      "@core": resolve("src/core"),
      "@application": resolve("src/application"),
      "@adapters": resolve("src/adapters"),
      "@apps": resolve("src/apps"),
      "@shared": resolve("src/shared"),
      "@manifest": resolve("manifest.json"),
      obsidian: resolve("tests/support/obsidian/index.ts"),
    },
  },
  test: {
    environment: "node",
    globals: true,
    setupFiles: ["tests/support/timeLimits.ts"],
    pool: "forks",
    hookTimeout: 2000,
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["tests/unit/**/*.test.ts"], testTimeout: 1000 },
      },
      {
        extends: true,
        test: { name: "scenario", include: ["tests/scenario/**/*.test.ts"], testTimeout: 5000 },
      },
    ],
    coverage: {
      provider: "v8",
      all: true,
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.d.ts"],
      reporter: ["text", "html", "lcov", "json-summary"],
      reportsDirectory: "coverage",
      thresholds: {
        perFile: false,
        "src/core/**": { statements: 90, branches: 85, functions: 90, lines: 90 },
        "src/application/**": { statements: 86, branches: 76, functions: 86, lines: 86 },
        "src/adapters/**": { statements: 83, branches: 73, functions: 84, lines: 84 },
        "src/apps/**": { statements: 50, branches: 43, functions: 46, lines: 50 },
      },
    },
  },
});
