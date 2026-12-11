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
});
