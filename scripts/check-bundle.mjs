import { readFile } from "fs/promises";
import { resolve } from "path";
import process from "process";
import { pathToFileURL } from "url";

/**
 * Fails when the built plugin bundle still reaches for Node built-ins. Obsidian
 * Mobile runs the bundle in a browser runtime with no `require`, so a single
 * such reference stops the plugin from loading at all.
 *
 * This guards the bundle against load-time failures. Source-level rules for
 * plugin code, including the Node-only `Buffer` global, live in
 * tests/scenario/arch/import-boundaries.test.ts.
 *
 * The one tolerated reference is `window.require("child_process")`: the desktop process
 * launcher calls it exactly once, inside a function guarded by `Platform.isDesktopApp`, so it never runs
 * while the bundle loads. A bare `require` of it and every other built-in still fail.
 */

const FORBIDDEN_MODULES = [
  "assert",
  "buffer",
  "child_process",
  "crypto",
  "dns",
  "fs",
  "fs/promises",
  "http",
  "https",
  "net",
  "os",
  "path",
  "readline",
  "stream",
  "tls",
  "url",
  "util",
  "worker_threads",
  "zlib",
];

const TOLERATED_REFERENCE = 'window.require("child_process")';

/** Lists the bundle-size and Node built-in violations of a bundle's source text. */
export function findBundleViolations(bundle, maxBundleBytes) {
  const failures = [];
  const bytes = Buffer.byteLength(bundle, "utf8");
  if (bytes > maxBundleBytes) {
    failures.push(`bundle is ${bytes} bytes (budget: ${maxBundleBytes} bytes)`);
  }
  for (const moduleName of FORBIDDEN_MODULES) {
    const pattern = new RegExp(
      `require\\(\\s*["'](?:node:)?${moduleName.replace("/", "\\/")}["']\\s*\\)`,
      "g",
    );
    const matches = [...bundle.matchAll(pattern)];
    const tolerated = matches.filter((match) =>
      isToleratedReference(bundle, match.index, match[0]),
    ).length;
    const count = matches.length - tolerated;
    if (count > 0) failures.push(`require("${moduleName}") appears ${count}x`);
    if (moduleName === "child_process" && tolerated !== 1) {
      failures.push(`${TOLERATED_REFERENCE} appears ${tolerated}x (expected exactly once)`);
    }
  }
  return failures;
}

/** Tells whether a match is exactly `window.require("child_process")` on a bare `window`. */
function isToleratedReference(bundle, index, text) {
  const start = index - "window.".length;
  if (start < 0) return false;
  if (bundle.slice(start, index + text.length) !== TOLERATED_REFERENCE) return false;
  return !/[\w$.]/.test(bundle[start - 1] ?? "");
}

async function main() {
  const bundlePath = resolve(process.env.ATTEST_OUTPUT_DIR ?? "dist", "main.js");
  const maxBundleBytes = Number(process.env.ATTEST_MAX_BUNDLE_BYTES ?? 3_200_000);

  let bundle;
  try {
    bundle = await readFile(bundlePath, "utf8");
  } catch (error) {
    console.error(`Bundle check failed: could not read ${bundlePath}.`);
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }

  const failures = findBundleViolations(bundle, maxBundleBytes);
  if (failures.length > 0) {
    console.error(`Bundle check failed for ${bundlePath}:`);
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    console.error("\nNode built-ins are unavailable on Obsidian Mobile.");
    console.error("Route the dependency through a port in src/application/ports/ instead.");
    process.exit(1);
  }

  console.log(`Bundle check passed: no Node built-ins in ${bundlePath}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
