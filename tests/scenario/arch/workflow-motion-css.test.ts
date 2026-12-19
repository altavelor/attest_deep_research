import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("workflow motion stylesheet", () => {
  it("disables ring, wave, and card animation when reduced motion is preferred", () => {
    const css = readFileSync(resolve("src/apps/obsidian/ui/chat/workflow-motion.css"), "utf8");
    const reducedMotion = css.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}/,
    )?.[1];

    expect(reducedMotion).toMatch(
      /\.attest-chat__workflow-icon--ring\s*,\s*\.attest-chat__wave\s*>\s*span\s*\{[^}]*animation:\s*none\b/,
    );
    expect(reducedMotion).toMatch(
      /\.attest-chat__wave\s*>\s*span\s*\{[^}]*color:\s*var\(--text-normal\)/,
    );
    expect(reducedMotion).toMatch(
      /\.attest-chat__tool-card--loading\s*\{[^}]*animation:\s*none\b[^}]*opacity:\s*0\.7\b/,
    );
  });
});
