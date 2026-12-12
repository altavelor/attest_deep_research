import { dropEmptyTableColumns } from "@core/research";

describe("dropEmptyTableColumns", () => {
  it("drops body-empty columns with header and separator cells and leaves everything else", () => {
    const unchanged = [
      "|Год|Источник|\n|---|---|\n|2020|a|\n",
      "| Год | Источник |\n| --- | --- |\n",
      "```\n| Год | Источник |\n| --- | --- |\n| 2020 | |\n```\n",
      "| S |\n|---|\n| | Important conclusion paragraph.\n\nMore.",
    ];
    for (const markdown of unchanged) expect(dropEmptyTableColumns(markdown)).toBe(markdown);

    expect(
      dropEmptyTableColumns(
        "Before\n\n| Год | Рост | Источник |\n| :-- | --: | --- |\n| 2020 | 5 | |\n| 2021 | 6 |\n\nAfter",
      ),
    ).toBe("Before\n\n| Год | Рост |\n| :-- | --: |\n| 2020 | 5 |\n| 2021 | 6 |\n\nAfter");
    expect(dropEmptyTableColumns("Text\n| A | B |\n| - | - |\n| | |\nTail")).toBe("Text\nTail");
    expect(dropEmptyTableColumns("| A | S |\n| - | - |\n| 1 | | Tail |\n")).toBe(
      "| A |\n| - |\n| 1 | Tail |\n",
    );
    expect(dropEmptyTableColumns("> | A | S |\r\n> | - | - |\r\n> | 1 | |\r\n")).toBe(
      "> | A |\r\n> | - |\r\n> | 1 |\r\n",
    );
  });

  it("drops only the columns an edit emptied when the earlier text is given", () => {
    const tracker = "| Date | Weight | Source |\n| - | - | - |\n| May | | [a] |\n";
    const template = "| Date | Notes |\n| - | - |\n| | |\n";
    const after = `${tracker.replace("[a]", "")}\n${template}`;

    expect(dropEmptyTableColumns(after, `${tracker}\n${template}`)).toBe(
      `| Date | Weight |\n| - | - |\n| May |  |\n\n${template}`,
    );
    expect(dropEmptyTableColumns(after, "No table.")).toBe(after);
  });

  it("stays linear on a wide table", () => {
    const wide = `|${"a|".repeat(3_000)}\n|${"-|".repeat(3_000)}\n${"|1|\n".repeat(4_000)}`;

    expect(dropEmptyTableColumns(wide)).toBe(`| a |\n| - |\n${"| 1 |\n".repeat(4_000)}`);
  });

  it("stays linear on many tables", () => {
    const many = "|a|b|\n|-|-|\n|1||\n\n".repeat(2_000);

    expect(dropEmptyTableColumns(many)).toBe("| a |\n| - |\n| 1 |\n\n".repeat(2_000));
  });
});
