#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SECTION_HEADING = /^## \[([^\]]+)\]/;
const LINK_REFERENCE = /^\[[^\]]+\]: \S+/;

/**
 * Returns the changelog text written for one released version, without its heading.
 * Throws when the version has no section or the section is empty.
 */
export function extractReleaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => SECTION_HEADING.exec(line)?.[1] === version);
  if (start === -1) throw new Error(`CHANGELOG.md has no section for version ${version}`);

  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (SECTION_HEADING.test(line) || LINK_REFERENCE.test(line)) break;
    body.push(line);
  }

  const notes = body.join("\n").trim();
  if (notes === "") throw new Error(`The CHANGELOG.md section for version ${version} is empty`);
  return notes;
}

function main() {
  const [version, outputPath] = process.argv.slice(2);
  if (!version || !outputPath) {
    console.error("Usage: node scripts/release-notes.mjs <version> <output-file>");
    process.exitCode = 1;
    return;
  }
  try {
    const changelog = readFileSync(resolve("CHANGELOG.md"), "utf8");
    writeFileSync(resolve(outputPath), `${extractReleaseNotes(changelog, version)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
