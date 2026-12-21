import { describe, expect, it } from "vitest";

import { readStyles } from "../../support/readStyles";

const styles = readStyles();

describe("mobile stylesheet contract", () => {
  it("wraps settings rows in a narrow container and sizes their touch targets", () => {
    expect(styles).toMatch(
      /@container\s*\(max-width: 520px\)\s*\{\s*\.attest-setting-row\s*\{[^}]*flex-wrap:\s*wrap/,
    );
    expect(styles).toMatch(
      /@media \(hover: none\), \(pointer: coarse\)\s*\{[\s\S]*?\.attest-setting-row \.clickable-icon[^{]*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px/,
    );
  });

  it("declares the narrow-screen, coarse-pointer, viewport and wrapping rules", () => {
    expect(styles).toContain("@media (max-width: 600px)");
    expect(styles).toMatch(
      /\.attest-settings-profile-list__item,[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)/s,
    );
    expect(styles).toMatch(/\.attest-settings-profile-table__header\s*\{[^}]*display:\s*none/s);

    expect(styles).toContain("@media (hover: none), (pointer: coarse)");
    expect(styles).toMatch(
      /\.attest-chat__message-actions,[\s\S]*?\.attest-chat__saved-actions[\s\S]*?opacity:\s*1/s,
    );
    expect(styles).toContain("min-height: 44px");
    expect(styles).toContain("min-width: 44px");

    expect(styles).toContain("height: 100dvh");
    expect(styles).toContain("max-height: calc(100dvh - 1rem)");
    expect(styles).toContain("env(safe-area-inset-bottom)");

    expect(styles).toMatch(
      /\.attest-chat__citation-block-source,[\s\S]*?overflow-wrap:\s*anywhere/s,
    );
    expect(styles).toMatch(/\.attest-settings-index-list__meta,[\s\S]*?overflow-wrap:\s*anywhere/s);
  });
});
