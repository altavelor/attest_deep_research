import { openTableCallouts } from "@core/research/tableCallouts";
import { describe, expect, it } from "vitest";

const table = "> | A | B |\n> |---|---|\n> | 1 | 2 |";

describe("table callouts", () => {
  it("expands a collapsed callout that holds a table", () => {
    expect(openTableCallouts(`Text.\n\n> [!note]- Figures\n${table}\n`)).toBe(
      `Text.\n\n> [!note]+ Figures\n${table}\n`,
    );
  });

  it("leaves a calculation, a table outside the callout and quoted code as written", () => {
    const written = [
      "> [!note]- Working\n> 2 - 1 = 1 | ---",
      `> [!note]- Working\n> 2 - 1 = 1\n\n${table}`,
      `\`\`\`\n> [!note]- Figures\n${table}\n\`\`\``,
    ];

    for (const markdown of written) expect.soft(openTableCallouts(markdown)).toBe(markdown);
  });
});
