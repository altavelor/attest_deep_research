import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface LintModule {
  lintTypeScriptSpecifier(specifier: string): string;
  lintFailures(results: readonly { errorCount: number; warningCount: number }[]): string[];
}

const specifier = pathToFileURL(resolve("scripts/lint.mjs")).href;
const { lintTypeScriptSpecifier, lintFailures } = (await import(
  /* @vite-ignore */ specifier
)) as LintModule;

describe("lint script", () => {
  it("maps the typescript package and its subpaths to the TypeScript 6 API only", () => {
    expect(lintTypeScriptSpecifier("typescript")).toBe("@typescript/typescript6");
    expect(lintTypeScriptSpecifier("typescript/package.json")).toBe(
      "@typescript/typescript6/package.json",
    );
    expect(lintTypeScriptSpecifier("typescript-eslint")).toBe("typescript-eslint");
  });

  it("fails on a warning as on an error and passes a clean run", () => {
    expect(lintFailures([{ errorCount: 0, warningCount: 1 }])).toEqual([
      "ESLint reported 1 problem(s).",
    ]);
    expect(lintFailures([{ errorCount: 2, warningCount: 0 }])).toEqual([
      "ESLint reported 2 problem(s).",
    ]);
    expect(lintFailures([{ errorCount: 0, warningCount: 0 }])).toEqual([]);
  });

  it("fails a run that read no files", () => {
    expect(lintFailures([])).toEqual(["ESLint read no files, so no rule was checked."]);
  });
});
