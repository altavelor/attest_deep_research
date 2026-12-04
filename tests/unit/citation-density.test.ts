import { describe, expect, it } from "vitest";
import {
  markdownTableRanges,
  normalizeCitationDensity,
  normalizeCitationDensityWithDiagnostics,
  replaceCitationTokens,
} from "@core/research";

describe("normalizeCitationDensity", () => {
  it("collapses duplicate known labels within one citation group", () => {
    const labels = new Set(["source-a"]);

    expect(normalizeCitationDensity("Claim [source-a][source-a][source-a].", labels)).toBe(
      "Claim [source-a].",
    );
  });

  it("keeps the first repeated label in adjacent sentences and resets at a paragraph boundary", () => {
    const labels = new Set(["source-a"]);
    const answer =
      "First claim [source-a]. Second claim [source-a]. Third claim [source-a].\n\nFourth claim [source-a].";

    expect(normalizeCitationDensity(answer, labels)).toBe(
      "First claim [source-a]. Second claim. Third claim.\n\nFourth claim [source-a].",
    );
  });

  it("recognizes CJK sentence boundaries", () => {
    expect(normalizeCitationDensity("甲 [source-a]。乙 [source-a]。", new Set(["source-a"]))).toBe(
      "甲 [source-a]。乙。",
    );
  });

  it("preserves the last occurrence of every label when the default sentence cap cannot be met", () => {
    const labels = new Set(["source-a", "source-b", "source-c", "source-d"]);
    const answer = "Claim [source-a][source-b][source-c][source-d].";

    expect(normalizeCitationDensity(answer, labels)).toBe(answer);
  });

  it("enforces the default maximum of three labels when an excess label occurs later", () => {
    const labels = new Set(["source-a", "source-b", "source-c", "source-d"]);

    expect(
      normalizeCitationDensity(
        "Combined claim [source-a][source-b][source-c][source-d]. Later detail [source-d].",
        labels,
      ),
    ).toBe("Combined claim [source-a][source-b][source-c]. Later detail [source-d].");
  });

  it("preserves and numbers table citations while applying density rules to the surrounding prose", () => {
    const labels = new Set(["source-a", "source-b", "source-c", "source-d", "source-e"]);
    const table = [
      "| Zone | Evidence |",
      "| :--- | ---: |",
      "| North. 12 руб./м³ | [source-a][source-b][source-c][source-d] |",
      "| South. 8 руб./м³ | [source-a][source-a] |",
      "| West. 10 руб./м³ | [source-a][source-e] |",
    ].join("\n");
    const quotedTable = [
      "> Zone | Evidence",
      "> --- | :---:",
      "> East. 16 руб./м³ | [source-d][source-d]",
    ].join("\n");
    const answer = [
      "Summary [source-a][source-a]. Context [source-b][source-c][source-d][source-e].",
      table,
      "Follow-up [source-b].",
      "",
      quotedTable,
    ].join("\n");

    const result = normalizeCitationDensityWithDiagnostics(answer, labels);

    expect(result).toEqual({
      text: [
        "Summary [source-a]. Context [source-b][source-c][source-d][source-e].",
        table,
        "Follow-up.",
        "",
        quotedTable,
      ].join("\n"),
      removedOccurrences: 2,
      removedByLabel: { "source-a": 1, "source-b": 1 },
    });

    const orderedLabels = [...labels];
    const numbered = replaceCitationTokens(
      result.text,
      labels,
      (label) => `[${orderedLabels.indexOf(label) + 1}]`,
    );
    expect(numbered).toContain(
      [
        "| North. 12 руб./м³ | [1][2][3][4] |",
        "| South. 8 руб./м³ | [1][1] |",
        "| West. 10 руб./м³ | [1][5] |",
      ].join("\n"),
    );
    expect(numbered).toContain("> East. 16 руб./м³ | [4][4]");

    const mixedEndings = `First [source-a].\r${table}\n\nSecond [source-a]. Third [source-a].`;
    expect(normalizeCitationDensity(mixedEndings, labels)).toBe(
      `First [source-a].\r${table}\n\nSecond [source-a]. Third.`,
    );
  });

  it("thins pipe text without a table delimiter while preserving fenced code", () => {
    const labels = new Set(["source-a"]);
    const fencedExample = [
      "```md",
      "| Example | Evidence |",
      "| --- | --- |",
      "| A | [source-a][source-a] |",
      "```",
    ].join("\n");
    const answer = [
      "| First [source-a][source-a] |",
      "| Still prose [source-a][source-a] |",
      "",
      fencedExample,
    ].join("\n");

    expect(normalizeCitationDensity(answer, labels)).toBe(
      ["| First [source-a] |", "| Still prose [source-a] |", "", fencedExample].join("\n"),
    );
    const quotedExample = fencedExample
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    expect(markdownTableRanges(`${answer}\n\n${quotedExample}`)).toEqual([]);

    const invalidTables = [
      ["| Region \\| zone | Source |", "|---|---|---|", "| A | [source-a] |"],
      ["## Region | Source", "--- | ---", "| A | [source-a] |"],
      ["- Region | Source", "--- | ---", "| A | [source-a] |"],
      ["    | Region | Source |", "    |---|---|", "    | A | [source-a] |"],
      ["> 100. Prices", ">", ">          | A | B |", ">          |---|---|"],
    ];
    for (const lines of invalidTables) {
      expect(markdownTableRanges(lines.join("\n")), lines.join("\n")).toEqual([]);
    }

    const tableRows = [
      "| Outside \\| elsewhere | Evidence |",
      "| --- | --- |",
      "| A | [source-a] |",
    ];
    const nestedTableRows = tableRows.map((row) => `>      ${row}`);
    const cases = [
      { newline: "\r", before: fencedExample.split("\n"), rows: tableRows, after: [] },
      { newline: "\r\n", before: fencedExample.split("\n"), rows: tableRows, after: [] },
      {
        newline: "\n",
        before: [],
        rows: tableRows,
        after: ["## Heading | [source-a]", "- List item | [source-a]"],
      },
      {
        newline: "\n",
        before: [],
        rows: tableRows,
        after: ["- List item | [source-a]"],
      },
      {
        newline: "\n",
        before: ["> 100. Prices", ">"],
        rows: nestedTableRows,
        after: ["> 101. Next price | [source-a]"],
      },
    ];
    for (const { newline, before, rows, after } of cases) {
      const report = [...before, ...rows, ...after].join(newline);
      expect(
        markdownTableRanges(report).map(({ start, end }) => report.slice(start, end)),
        report,
      ).toEqual([rows.join(newline) + (after.length ? newline : "")]);
      const numbered = replaceCitationTokens(report, labels, () => "[1]");
      expect(numbered).toContain(rows.map((row) => row.replace("[source-a]", "[1]")).join(newline));
      if (newline !== "\n") expect(numbered).toContain(fencedExample.replaceAll("\n", newline));
    }
  });

  it("supports a lower per-sentence maximum without deleting a label's final occurrence", () => {
    const labels = new Set(["source-a", "source-b", "source-c"]);

    expect(
      normalizeCitationDensity(
        "Combined claim [source-a][source-b][source-c]. Later detail [source-c].",
        labels,
        { maxLabelsPerSentence: 2 },
      ),
    ).toBe("Combined claim [source-a][source-b]. Later detail [source-c].");
  });

  it("leaves markdown links, images, and ordinary bracketed prose unchanged", () => {
    const labels = new Set(["source-a"]);
    const answer =
      "Read [source-a](https://example.com/docs), view ![source-a](image.png), keep [source-a][docs], and keep [ordinary prose]. Claim [source-a][source-a].";

    expect(normalizeCitationDensity(answer, labels)).toBe(
      "Read [source-a](https://example.com/docs), view ![source-a](image.png), keep [source-a][docs], and keep [ordinary prose]. Claim [source-a].",
    );
  });

  it("leaves citation-like literals in inline, fenced, and indented code unchanged", () => {
    const labels = new Set(["source-a"]);
    const answer = [
      "Use `[source-a][source-a]` as an example.",
      "",
      "```text",
      "[source-a][source-a]",
      "```",
      "",
      "> ~~~text",
      "> [source-a][source-a]",
      "> ~~~",
      "",
      "100. | Region | Source |",
      "     | --- | --- |",
      "     | North. 12 руб./м³ | [source-a][source-a] |",
      "",
      "     > ~~~text",
      "     > [source-a][source-a]",
      "     > ~~~",
      "     > Code example:",
      "     >",
      "     >     [source-a][source-a]",
      "     >     [source-a][source-a]",
      "",
      "    [source-a][source-a]",
      "",
      "Claim [source-a][source-a].",
      "    Indented continuation [source-a].",
    ].join("\n");

    const normalized = normalizeCitationDensity(answer, labels);
    expect
      .soft(normalized)
      .toBe(
        answer
          .replace("Claim [source-a][source-a].", "Claim [source-a].")
          .replace("Indented continuation [source-a].", "Indented continuation."),
      );
    expect
      .soft(replaceCitationTokens(normalized, labels, () => "[1]"))
      .toContain("     >     [source-a][source-a]\n     >     [source-a][source-a]");

    for (const prefix of ["- ", "> "]) {
      const inline = prefix + "```literal [source-a]```";
      const linePrefix = prefix === "- " ? "  " : prefix;
      const report = `${inline}\n${linePrefix}Claim [source-a][source-a].`;
      expect
        .soft(normalizeCitationDensity(report, labels))
        .toBe(`${inline}\n${linePrefix}Claim [source-a].`);
      expect
        .soft(replaceCitationTokens(report, labels, () => "[1]"))
        .toBe(`${inline}\n${linePrefix}Claim [1][1].`);
    }
  });

  it("protects Markdown references only when their definitions start at a block boundary", () => {
    const labels = new Set(["source-a", "source-b", "source-c"]);
    const answer = [
      "Read [guide][source-a]. Open [source-a]. Revisit [source-a].",
      "Open [source-c]. Revisit [source-c].",
      "",
      "Claim [source-b]. Repeat [source-b]. Background.",
      "[source-b]: /literal",
      "",
      "[source-a]: https://example.com/guide",
      "> [source-c]: https://example.com/quoted",
    ].join("\n");

    expect(normalizeCitationDensity(answer, labels)).toBe(
      answer.replace("Repeat [source-b].", "Repeat."),
    );
  });

  it("preserves a full Markdown reference link whose text and known reference id match", () => {
    const labels = new Set(["source-a"]);
    const answer = ["Read [source-a][source-a].", "", "[source-a]: https://example.com/guide"].join(
      "\n",
    );

    expect(normalizeCitationDensity(answer, labels)).toBe(answer);
  });

  it("only changes labels present in the whitelist", () => {
    const labels = new Set(["source-a"]);

    expect(
      normalizeCitationDensity("Known [source-a][source-a]. Unknown [source-x][source-x].", labels),
    ).toBe("Known [source-a]. Unknown [source-x][source-x].");
  });

  it("returns text without citations byte-for-byte unchanged", () => {
    const answer = "  Plain answer with [ordinary prose].\n\n- Exact spacing stays.  \n";

    expect(normalizeCitationDensity(answer, new Set(["source-a"]))).toBe(answer);
  });
});
