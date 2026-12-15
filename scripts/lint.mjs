#!/usr/bin/env node
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const TYPESCRIPT_API_PACKAGE = "@typescript/typescript6";
const LINTED_PATHS = ["src", "manifest.json", "package.json", "LICENSE"];

/**
 * Maps every `typescript` import of the lint process to the TypeScript 6 API package, because
 * typescript-eslint needs a JavaScript compiler API and TypeScript 7 ships none.
 */
export function lintTypeScriptSpecifier(specifier) {
  if (specifier !== "typescript" && !specifier.startsWith("typescript/")) return specifier;
  return TYPESCRIPT_API_PACKAGE + specifier.slice("typescript".length);
}

/**
 * Lists the reasons a lint run fails. A warning fails it like an error, because the Obsidian
 * plugin review reports both, and a run that read no files would otherwise pass silently.
 */
export function lintFailures(results) {
  if (results.length === 0) return ["ESLint read no files, so no rule was checked."];
  const problems = results.reduce((sum, file) => sum + file.errorCount + file.warningCount, 0);
  return problems > 0 ? [`ESLint reported ${problems} problem(s).`] : [];
}

/** Runs ESLint with the repository configuration and returns the exit code. */
async function main() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(lintTypeScriptSpecifier(specifier), context);
    },
  });
  const { ESLint } = await import("eslint");
  const eslint = new ESLint();
  const results = await eslint.lintFiles(LINTED_PATHS);
  const formatter = await eslint.loadFormatter("stylish");
  process.stdout.write(await formatter.format(results));

  const failures = lintFailures(results);
  for (const failure of failures) process.stderr.write(`lint: ${failure}\n`);
  return failures.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
