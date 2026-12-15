import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface ReleaseNotesModule {
  extractReleaseNotes(changelog: string, version: string): string;
}

const specifier = pathToFileURL(resolve("scripts/release-notes.mjs")).href;
const { extractReleaseNotes } = (await import(/* @vite-ignore */ specifier)) as ReleaseNotesModule;

const changelog = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "## [0.2.0] - 2026-02-01",
  "",
  "### Added",
  "",
  "- A new thing.",
  "",
  "## [0.1.0] - 2026-01-01",
  "",
  "- First release.",
  "",
  "[unreleased]: https://example.test/compare/0.2.0...HEAD",
].join("\n");

describe("release notes extraction", () => {
  it("returns the section of a version up to the next heading", () => {
    expect(extractReleaseNotes(changelog, "0.2.0")).toBe("### Added\n\n- A new thing.");
  });

  it("stops the last section before the link references", () => {
    expect(extractReleaseNotes(changelog, "0.1.0")).toBe("- First release.");
  });

  it("rejects a version without a section and an empty section", () => {
    expect(() => extractReleaseNotes(changelog, "0.3.0")).toThrow("no section for version 0.3.0");
    expect(() => extractReleaseNotes(changelog, "Unreleased")).toThrow("is empty");
  });
});
