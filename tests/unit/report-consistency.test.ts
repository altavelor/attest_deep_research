import { describe, expect, it } from "vitest";

import {
  consistencyRemarks,
  figureTokens,
  staleFigures,
  type StaleSection,
} from "@core/research/deepResearch";

const tokens = (text: string) => [...figureTokens(text)];

describe("figure tokens", () => {
  it("normalizes digit groups, the decimal separator and dates, and keeps only three digits or more", () => {
    const rows: [string, string[]][] = [
      ["15 154,4 units", ["15154.4"]],
      ["5 350 and 5 350 and 5 350", ["5350"]],
      ["1 500 000, 6300 and 12.5 and 0,75", ["1500000", "6300", "12.5", "0.75"]],
      ["due 05.03.2024 and 5.3", ["05.03.2024"]],
      ["99 and 100 and 9,9 and 9,99", ["100", "9.99"]],
      ["1899 1900 2100 2101", ["1899", "2101"]],
      ["1 950 and 2 100 and 2024,5", ["1950", "2100", "2024.5"]],
      ["2024 535 units", ["535"]],
      ["H2500 and ID4000 and 4000₽", ["4000"]],
      ["see [12345] and [source-1:revision-2]", ["12345"]],
      ["```a`b 77777\n88888", ["77777", "88888"]],
      ["```\n11111\n``` tail\n22222\n```\n33333", ["33333"]],
    ];

    for (const [text, expected] of rows) expect([text, tokens(text)]).toEqual([text, expected]);
  });

  it("leaves out citation tokens, links, addresses, code spans and fenced blocks", () => {
    const text = [
      "Price 6 300 [source-1234:revision-5678] [url:https://shop.example/item/98765].",
      "[Catalog 77777](https://shop.example/catalog/55555) and ![chart 88888](img/99999.png).",
      "See https://shop.example/page/44444 and `33333` here.",
      "```json",
      '{"value": 22222}',
      "```",
      "``a ` 11111 `` and ~~~",
      "~~~",
      "13579",
      "```",
      "24680",
      "~~~",
      "````",
      "```",
      "33333",
      "````",
      "| --- | :---: |",
      "| Block | 4 100 |",
    ].join("\n");

    expect(tokens(text)).toEqual(["6300", "4100"]);
  });

  it("reads a text of 60 000 repeated link, citation and code openers to its one figure", () => {
    const pieces = [
      "[".repeat(60_000),
      "![".repeat(30_000),
      "[S1-".repeat(15_000),
      "[](".repeat(20_000),
      "[a](".repeat(15_000),
      `x ${"`".repeat(60_000)}`,
      "`5000`".repeat(10_000),
      "```\n".repeat(15_000),
    ];

    for (const piece of pieces) expect(tokens(`${piece}\nPrice 6 300 rub.`)).toEqual(["6300"]);
  });
});

const TABLE = [
  "## Prices\n\n",
  "| Material | Price, rub/m3 |\n| --- | --- |\n",
  "| Aerated concrete | 6 300 |\n| Brick | 7 450 |\n\n",
].join("");
const REVISED_TABLE = TABLE.replace("6 300", "5 350");
const block = (json: string) => `## Prices\n\n\`\`\`attest-block\n${json}\n\`\`\`\n\n`;
const CONCLUSION =
  "## Conclusion\n\nAerated concrete costs 6 300 rub/m3, below brick at 7 450 rub/m3.\n";
const SUMMARY = "## Summary\n\nBrick costs 7 450 rub/m3.\n";

describe("stale figures", () => {
  it("finds the untouched section that still holds a replaced figure, and not one a revised section holds or the revision kept", () => {
    const tableBefore = [TABLE, CONCLUSION, SUMMARY];
    const tableAfter = [REVISED_TABLE, CONCLUSION, SUMMARY];
    expect(staleFigures(tableBefore, tableAfter, new Set([1]))).toEqual([
      { section: 2, figures: ["6300"], replacedIn: [1] },
    ]);

    const before = ["## A\n\nPrice 6 300.\n\n", "## B\n\nNo figure.\n\n", "## C\n\nPrice 6 300.\n"];
    const dropped = "## A\n\nNo price.\n\n";
    const rows: [string, string[], number[], StaleSection[]][] = [
      ["moved to a revised section", [dropped, "## B\n\nNow 6 300.\n\n", before[2]!], [1, 2], []],
      [
        "kept by its own revision",
        ["## A\n\nPrice 6 300 or 5 000.\n\n", before[1]!, before[2]!],
        [1],
        [],
      ],
      ["not revised at all", before, [], []],
    ];

    for (const [name, after, revised, expected] of rows) {
      expect([name, staleFigures(before, after, new Set(revised))]).toEqual([name, expected]);
    }
  });

  it("counts the figures of chart and block fences, as written and without their cited ids", () => {
    const stated = block('{"rows": [["Aerated concrete", 6300], ["Brick", "7 450"]]}');
    expect(staleFigures([TABLE, stated], [REVISED_TABLE, stated], new Set([1]))).toEqual([
      { section: 2, figures: ["6300"], replacedIn: [1] },
    ]);

    const priced = "## Summary\n\nIt costs 6 300,50 rub, lot 7450.\n";
    const before = [TABLE.replace("6 300", "6 300,50"), priced];
    const moved = block('{"rows": [["Aerated concrete",6300.50],["Brick","7 450"]]}');
    expect(staleFigures(before, [moved, priced], new Set([1]))).toEqual([]);

    const scaled = block('{"value": {"op": "scale", "inputs": [7450, 1000]}}');
    const lot = "## Lot\n\n1 000 units.\n";
    const rewritten = block('{"value": "7 450"}');
    expect(staleFigures([scaled, lot], [rewritten, lot], new Set([1]))).toEqual([]);

    const labelled = block(
      '{"type": "metrics", "items": [{"label": "Now", "value": 6300}]}',
    ).replace("attest-block", "json");
    expect(
      staleFigures([labelled, CONCLUSION], ["## Prices\n\nNone.\n", CONCLUSION], new Set([1])),
    ).toEqual([{ section: 2, figures: ["6300"], replacedIn: [1] }]);

    const dropped = block('{"citationIds": ["web:6300a1"], "title": "None"}');
    const broken = block('{"value": 6300');
    for (const after of [dropped, broken]) {
      expect(staleFigures([TABLE, CONCLUSION], [after, CONCLUSION], new Set([1]))).toMatchObject([
        { section: 2, figures: ["6300", "7450"] },
      ]);
    }
  });

  it("lists at most 4 sections of at most 8 figures each, in section order, with where each figure was removed", () => {
    const figures = Array.from({ length: 10 }, (_, index) => `${1000 + index * 7}`);
    const old = (list: string[]) => `## Old\n\n${list.join(" ")}\n\n`;
    const repeat = (number: number, list: string[]) => `## S${number}\n\n${list.join(" ")}\n\n`;
    const before = [
      old(figures.slice(0, 5)),
      old(figures.slice(5)),
      repeat(3, [...figures.slice(5), ...figures.slice(0, 5)]),
      ...[4, 5, 6, 7].map((n) => repeat(n, figures)),
    ];
    const after = ["## Old\n\nNone.\n\n", "## Old\n\nNone.\n\n", ...before.slice(2)];

    const stale = staleFigures(before, after, new Set([1, 2]));

    expect(stale.map((section) => section.section)).toEqual([3, 4, 5, 6]);
    expect(stale[0]!.figures).toEqual([...figures.slice(5), ...figures.slice(0, 3)]);
    expect(stale[0]!.replacedIn).toEqual([1, 2]);
    expect(stale[1]!.figures).toEqual(figures.slice(0, 8));
    expect(staleFigures(before, after, new Set([1]))[0]).toMatchObject({
      figures: figures.slice(0, 5),
      replacedIn: [1],
    });
  });
});

describe("consistency remarks", () => {
  it("quotes the first sentence or table row of the section that holds a stale figure", () => {
    const sections = [
      "## Notes\n\nIntro without figures. The block costs 6 300 rub. Later 6 300 again.\n",
      "## Table\n\n```\n6 300 in code\n```\n\n| Material | Price |\n| Block | 6 300 |\n",
      "## Missing\n\nNothing here.\n",
      `## Long\n\n${"6 300 ".repeat(100)}\n`,
    ];
    const stale = [1, 2, 3, 4].map((section) => ({
      section,
      figures: ["6300"],
      replacedIn: [5, 6],
    }));
    let count = 0;

    const remarks = consistencyRemarks(stale, sections, (prefix) => `${prefix}-${++count}`);

    expect(remarks.map((remark) => remark.quote)).toEqual([
      "The block costs 6 300 rub.",
      "| Block | 6 300 |",
      null,
      "6 300 ".repeat(100).trim().slice(0, 300),
    ]);
    expect(remarks[0]).toEqual({
      remarkId: "consistency-1",
      section: 1,
      quote: "The block costs 6 300 rub.",
      problem: "The section states 6300, which was removed from revised section 5, 6.",
      needs: "rewrite",
      title: "",
      task: "",
    });
    expect(remarks.map((remark) => remark.section)).toEqual([1, 2, 3, 4]);
    for (const [index, remark] of remarks.entries()) {
      if (remark.quote !== null) expect(sections[index]).toContain(remark.quote);
    }
  });
});
