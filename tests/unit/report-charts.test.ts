import { shapeChart, type ChartArtifact } from "@core/media";
import {
  extractReportBlocks,
  MAX_REPORT_BLOCK_CHARS,
} from "@core/research/deepResearch/reportBlocks";
import { groundingOf } from "@core/research/deepResearch/reportGrounding";

function chartInput(values: number[], chartType = "line") {
  return JSON.stringify({
    title: "Annual readings",
    chartType,
    xLabel: "Year",
    yLabel: "Units",
    subtitle: "Units [s2]",
    caption: "Recorded readings [source-7:revision-9][S3].",
    series: [{ name: "Readings", points: values.map((y, index) => ({ x: 2020 + index, y })) }],
  });
}

function chartFence(body: string) {
  return ["```attest-chart", body, "```"].join("\n");
}

function blockFence(input: object) {
  return ["```attest-block", JSON.stringify(input), "```"].join("\n");
}

function readings(chartType: ChartArtifact["chartType"], ...series: number[][]): ChartArtifact {
  return {
    type: "chart",
    id: "report-chart-1",
    title: "Readings",
    chartType,
    series: series.map((values, index) => ({
      name: `Series ${index}`,
      points: values.map((y, x) => ({ x: `P${x}`, y })),
    })),
  };
}

function shaped(chartType: ChartArtifact["chartType"], ...series: number[][]) {
  const result = shapeChart(readings(chartType, ...series));
  return "table" in result ? "text table" : result.type;
}

describe("report charts", () => {
  it("keeps the report and grounds chart values in locale numbers", () => {
    const example = ["~~~~markdown", chartFence(chartInput([1, 2])), "~~~~"].join("\n");
    const values = [
      17280.7, -3210.3, -2.5, 6000123, 1.234, 1234, 2023, 125, 91, 12, 18, 1234.567, 1e-7, 0, 12.34,
      56.78, 5678,
    ];
    const title = 'Readings for "9007199254740993" and 1e-400';
    const body = chartInput(values)
      .replace('"Annual readings"', JSON.stringify(title))
      .padEnd(MAX_REPORT_BLOCK_CHARS);
    const chart = chartFence(body);
    const markdown = `Answer\n\n${example}\n\n${chart}\n\n## Next section\n`;
    const result = extractReportBlocks(markdown, [
      "Readings: 17 280,7; −3\u202f210,3; -2.5; 6\u00a0000\u00a0123; 1,234; two numbers 2023 125; range 2024−91; intervals [12, 18]; estimate [1234.567]; intervals [12.34–56.78] and [1,234;5,678]; threshold 0.000000100; baseline 0.",
    ]);

    expect(result.markdown).toBe(
      `Answer\n\n${example}\n\n\n%%attest-artifact report-chart-1%%\n\n\n## Next section\n`,
    );
    expect.soft(result.rejected).toBe(0);

    const quoted = [
      "> Before.",
      "> ~~~attest-chart",
      `> ${chartInput([12, 18])}`,
      "> ~~~",
      "> After.",
    ].join("\r\n");
    expect(extractReportBlocks(quoted, ["Interval [12, 18]."]).markdown).toBe(
      "> Before.\r\n>\r\n> After.",
    );
    const siblingItems = [
      "> > - Before.",
      "> >   ~~~attest-chart",
      `> >   ${chartInput([12, 18])}`,
      "> >   ~~~",
      "> > - After.",
    ].join("\n");
    const nested = extractReportBlocks(siblingItems, ["Interval [12, 18]."]);
    expect.soft(nested.markdown).toBe("> > - Before.\n> >\n> > - After.");
    expect(nested.blocks).toHaveLength(1);
    expect(result.blocks).toMatchObject([
      {
        id: "report-chart-1",
        type: "chart",
        title,
        subtitle: "Units",
        caption: "Recorded readings.",
        series: [
          {
            points: values.map((y) => ({ y })),
          },
        ],
      },
    ]);
  });

  it("removes each rejected fence without treating its contents as report text", () => {
    const finding =
      "Readings: 7; −125; A-45; 2023 125; 12 345\u202f678; [source-911:revision-22]; [s74r52]; [S31]; " +
      "whole number 9007199254740993; fraction 0.30000000000000001; correction −0.";
    const rejected = [
      ["ungrounded", chartFence(chartInput([999]))],
      ["wrong sign", chartFence(chartInput([-45]))],
      ["year then separate count", chartFence(chartInput([2023125]))],
      ["mixed grouping", chartFence(chartInput([12345678]))],
      ["citation digits", chartFence(chartInput([911]))],
      ["short citation alias digits", chartFence(chartInput([74]))],
      ["short evidence label digits", chartFence(chartInput([31]))],
      ["rounded whole number", chartFence(chartInput([9007199254740992]))],
      ["rounded fraction", chartFence(chartInput([0.3]))],
      [
        "lossy JSON integer",
        chartFence(chartInput([7, 1]).replace('"y":1', '"y":9007199254740993')),
        "Readings: 7 and 9007199254740992.",
      ],
      [
        "lossy JSON fraction",
        chartFence(chartInput([7, 1]).replace('"y":1', '"y":0.30000000000000001')),
        "Readings: 7 and 0.3.",
      ],
      [
        "JSON underflow",
        chartFence(chartInput([7, 1]).replace('"y":1', '"y":1e-400')),
        "Readings: 7 and 0.",
      ],
      ["negative zero does not ground zero", chartFence(chartInput([0]))],
      ["unpersistable negative zero", chartFence(chartInput([0]).replace('"y":0', '"y":-0'))],
      [
        "unpersistable negative-zero coordinate",
        chartFence(chartInput([7, 125]).replace('"x":2020', '"x":-0')),
      ],
      ["invalid pie", chartFence(chartInput([7, -125], "pie"))],
      ["malformed JSON", chartFence("{invalid")],
      [
        "unescaped JSON tab",
        chartFence(chartInput([7, 125]).replace("Annual readings", "Annual\treadings")),
      ],
      ["non-object JSON", chartFence("[]")],
      ["oversized", chartFence(chartInput([7, 125]).padEnd(MAX_REPORT_BLOCK_CHARS + 1))],
      ["unclosed", `~~~attest-chart\r\n${chartInput([7, 125])}`],
    ] as const;

    for (const [reason, fence, source = finding] of rejected) {
      expect.soft(extractReportBlocks(`Answer.\n${fence}`, [source]), reason).toEqual({
        markdown: "Answer.\n",
        blocks: [],
        rejected: 1,
      });
    }
  });

  it("leaves no marker for a nested chart and drops marker lines the writer typed", () => {
    const markdown = [
      "%%attest-artifact report-chart-1[s9][[x]]%%  ",
      "%%attest-artifact report-chart-99%%",
      "%%attest-artifact report-chart-0%%",
      "~~~",
      "%%attest-artifact report-chart-2%%",
      "~~~",
      "> %%attest-artifact report-chart-3%%",
      "",
      "- Item",
      "  ```attest-chart",
      `  ${chartInput([1, 2])}`,
      "  ```",
      "",
      "End.",
    ].join("\n");

    const result = extractReportBlocks(markdown, ["1 and 2."]);

    expect(result.markdown).toBe(
      [
        "%%attest-artifact report-chart-0%%",
        "~~~",
        "%%attest-artifact report-chart-2%%",
        "~~~",
        "> %%attest-artifact report-chart-3%%",
        "",
        "- Item",
        "",
        "End.",
      ].join("\n"),
    );
    expect(result.blocks.map(({ id }) => id)).toEqual(["report-chart-1"]);
  });

  it("reads both fences, considers only the first six and numbers what it accepts in order", () => {
    const chart = chartFence(chartInput([1, 2]));
    const block = blockFence({
      type: "metrics",
      title: "Now",
      items: [{ label: "Reading", value: 1 }],
    });
    const seven = [chart, block, chart, block, chart, block, chart];
    const allValid = extractReportBlocks(seven.join("\n"), ["1 and 2."]);
    const numbers = [1, 2, 3, 4, 5, 6];
    expect(allValid.markdown).toBe(
      numbers.map((number) => `\n%%attest-artifact report-chart-${number}%%\n\n`).join(""),
    );
    expect(allValid.rejected).toBe(1);
    expect(allValid.blocks.map(({ id }) => id)).toEqual(
      numbers.map((number) => `report-chart-${number}`),
    );

    const withRejected = extractReportBlocks([chartFence("{invalid"), ...seven].join("\n"), [
      "1 and 2.",
    ]);
    expect(withRejected.rejected).toBe(3);
    expect(withRejected.blocks.map(({ id }) => id)).toEqual(
      numbers.slice(0, 5).map((number) => `report-chart-${number}`),
    );
  });

  it("removes what the material does not hold and computes the derived figures", () => {
    const material = ["In 2023 the rate was 16.18, in 2024 it was 16.62 at 3 banks, 1500 in all."];
    const metrics = (...items: object[]) => blockFence({ type: "metrics", title: "Rates", items });
    const change = (from: number) => ({ op: "percent-change", inputs: [from, 16.62] });
    const thirteen = Array.from({ length: 13 }, (_, index) => `s${index + 1}`);
    const reply = [
      metrics({ label: "Ungrounded", value: 99 }),
      metrics(
        { label: "Change", value: change(16.18), unit: "% [source-1:revision-1]" },
        { label: "Ungrounded input", value: change(17) },
        { label: "Ungrounded delta", value: 16.62, delta: { value: 0.44, tone: "good" } },
        { label: "Scaled", value: { op: "scale", inputs: [1500, 0.001] } },
        { label: "Ungrounded second input", value: { op: "difference", inputs: [16.18, 99] } },
        { label: "Ungrounded scaled", value: { op: "scale", inputs: [1700, 0.001] } },
      ),
      blockFence({
        type: "table",
        title: "Banks",
        columns: [{ label: "Year" }, { label: "Rate", numeric: true }],
        rows: [
          ["In 2023 [s1]", 16.18],
          ["In 2022", 16.18],
          ["In 2024", 17],
          ["In 2024", { op: "difference", inputs: [16.18, 16.62] }],
          ["In 2024", { op: "difference", inputs: [17, 16.62] }],
        ],
      }),
      blockFence({
        type: "timeline",
        title: "Rates by year",
        citationIds: thirteen,
        items: [
          { at: "2023-05", title: "Rate 16.18" },
          { at: "2024", title: "Rate 16.62", detail: "at 3 banks" },
          { at: "2025", title: "Rate 16.62" },
          { at: "2024", title: "Rate 18" },
          { at: "2024", title: "Rate 16.62", detail: "at 4 banks" },
        ],
      }),
      chartFence(
        JSON.stringify({
          title: "Before and after",
          chartType: "bar",
          variant: "dumbbell",
          series: ["Before", "After"].map((name, series) => ({
            name,
            points: ["A", "B", "C", "D"].map((x, index) => ({
              x,
              y: series === 1 && index === 3 ? 99 : 16.62,
            })),
          })),
        }),
      ),
    ].join("\n\n");
    const { blocks } = extractReportBlocks(reply, material, (ids) => [...ids]);

    expect(blocks).toMatchObject([
      {
        type: "metrics",
        items: [
          { label: "Change", value: 2.72, unit: "%" },
          { label: "Scaled", value: 1.5 },
        ],
        calculation: { lines: ["(16.62 − 16.18) ÷ 16.18 × 100 = 2.72", "1500 × 0.001 = 1.5"] },
        citationIds: ["source-1:revision-1"],
      },
      {
        type: "table",
        rows: [
          ["In 2023", 16.18],
          ["In 2024", 0.44],
        ],
        calculation: { lines: ["16.62 − 16.18 = 0.44"] },
        citationIds: ["s1"],
      },
      {
        type: "timeline",
        items: [{ at: "2023-05" }, { at: "2024" }],
        citationIds: thirteen.slice(0, 12),
      },
      { type: "chart" },
    ]);
    expect(blocks[3]).not.toHaveProperty("variant");
  });

  it("lists as an escaped table what can no longer stand as a block", () => {
    const reply = [
      blockFence({
        type: "timeline",
        title: "Dates",
        citationIds: ["source-1:revision-1"],
        items: [
          { at: "2024", title: "<b>\n%%attest-artifact report-chart-9%%" },
          { at: "2030", title: "Planned" },
        ],
      }),
      blockFence({
        type: "timeline",
        title: "Later",
        items: [
          { at: "2030", title: "Planned" },
          { at: "2031", title: "Planned" },
        ],
      }),
      chartFence(
        JSON.stringify({
          title: "Shares",
          chartType: "pie",
          series: [
            {
              name: "Share",
              points: [
                { x: "A|B", y: 9 },
                { x: "C", y: 70 },
              ],
            },
          ],
        }),
      ),
    ].join("\n\n");

    const result = extractReportBlocks(reply, ["In 2024 A held 9."], (ids) => [...ids]);

    expect(result.blocks).toEqual([]);
    expect(result.markdown).toBe(
      [
        "",
        "**Dates**",
        "",
        "|  |  |",
        "| --- | --- |",
        "| 2024 | &#60;b&#62; &#37;&#37;attest-artifact report-chart-9&#37;&#37; |",
        "",
        "[source-1:revision-1]",
        "",
        "",
        "",
        "",
        "**Shares**",
        "",
        "|  | Share |",
        "| --- | --- |",
        "| A&#124;B | 9 |",
        "",
        "",
      ].join("\n"),
    );
  });

  it("reads the numbers of texts, headers and scatter coordinates against the material", () => {
    const material = ["5 GW due 31.12.2030 at 3 sites: 16.18 and 16.62 in 2023 and 2024, 1500."];
    const table = (label: string, rows: unknown[][]) =>
      blockFence({ type: "table", title: "Sites", columns: [{ label: "Site" }, { label }], rows });
    const delta = (text: string) => ({ value: 16.18, text, tone: "good" });
    const grounded = [2023, 2024, 3, 1500, 16.18, 16.62, 5, 12];
    const reply = [
      blockFence({
        type: "metrics",
        title: "Rates",
        items: [
          {
            label: "Plan 88",
            unit: "per 88",
            value: 16.62,
            note: "at 99 sites",
            delta: delta("since 2022"),
          },
          { label: "Now", value: 16.62, note: "at 3 sites", delta: delta("since 2023") },
        ],
      }),
      table("Rate 2022", [["A", 16.18]]),
      table("Rate 2023 per 100,000", [
        ["5,000 MW", 16.18],
        ["31 December", 16.62],
      ]),
      chartFence(
        JSON.stringify({
          title: "Sites",
          chartType: "scatter",
          series: [
            {
              name: "Rate",
              points: [...grounded, 77, "78 sites"].map((x) => ({ x, y: 16.62 })),
            },
          ],
        }),
      ),
    ].join("\n\n");

    const { blocks } = extractReportBlocks(reply, material);

    expect(blocks).toEqual([
      {
        type: "metrics",
        id: "report-chart-1",
        title: "Rates",
        items: [
          { label: "Plan 88", unit: "per 88", value: 16.62, delta: { value: 16.18, tone: "good" } },
          { label: "Now", value: 16.62, note: "at 3 sites", delta: delta("since 2023") },
        ],
      },
      expect.objectContaining({ type: "table", rows: [["31 December", 16.62]] }),
      expect.objectContaining({
        type: "chart",
        series: [{ name: "Rate", points: grounded.map((x) => ({ x, y: 16.62 })) }],
      }),
    ]);
  });

  it("holds the figures of texts and column labels to their separators and written digits", () => {
    const claims: [material: string, claim: string, grounded: boolean][] = [
      ["5", "5.000", false],
      ["5", "5,000", false],
      ["5", "5'000'000", false],
      ["5000", "5,000", true],
      ["5.000", "5.000", true],
      ["4.375%", "4,375 %", true],
      ["1.5", "1,500", false],
      ["0.125", "0,125", true],
      ["125", "0,125", false],
      ["1234", "1\u00a0234 and 1’234", true],
      ["01.234", "1 234", false],
      ["0,125", "125", false],
      ["1234567", "1,234,567", true],
      ["1.234,5", "1 234.5", true],
      ["-45", "45", false],
      ["no figures", "km2, CO\u2082, H1, м²", true],
      ["04,375", "4.375", true],
      ["1234", "1,234.5", false],
      ["no figures", "１２５", false],
      ["no figures", "100", false],
      ["no figures", "增长5%", false],
    ];
    expect(claims.map(([material, claim]) => groundingOf([material]).text(claim))).toEqual(
      claims.map(([, , grounded]) => grounded),
    );

    const headers = ["Area, km2", "CO2, t", "Price per 1M tokens", "Deaths per 100,000", "Top 25"];
    const { label } = groundingOf(["no figures"]);
    expect(headers.map(label)).toEqual([true, true, true, true, false]);
  });

  it("keeps the fallback table of a nested fence after its list or quote, with its unit", () => {
    const pie = JSON.stringify({
      title: "Shares",
      chartType: "pie",
      yLabel: "%",
      citationIds: ["s1"],
      series: [
        {
          name: "Share",
          points: [
            { x: "A", y: 9 },
            { x: "C", y: 70 },
          ],
        },
      ],
    });
    const event = JSON.stringify({
      type: "timeline",
      title: "Dates",
      items: [
        { at: "2024", title: "Start" },
        { at: "2030", title: "End" },
      ],
    });
    const markdown = [
      "- Item",
      "  ```attest-chart",
      `  ${pie}`,
      "  ```",
      "- Next",
      "",
      "Between.",
      "",
      "> Quoted.",
      "> ```attest-block",
      `> ${event}`,
      "> ```",
    ].join("\n");

    const result = extractReportBlocks(markdown, ["In 2024 A held 9."], (ids) => [...ids]);

    expect(result.markdown).toBe(
      [
        "- Item",
        "",
        "- Next",
        "",
        "",
        "",
        "**Shares**",
        "",
        "&#37;",
        "",
        "|  | Share |",
        "| --- | --- |",
        "| A | 9 |",
        "",
        "[s1]",
        "",
        "Between.",
        "",
        "> Quoted.",
        "",
        "",
        "**Dates**",
        "",
        "|  |  |",
        "| --- | --- |",
        "| 2024 | Start |",
        "",
        "",
      ].join("\n"),
    );
  });

  it("turns a chart into cards or a text table on each side of its thresholds", () => {
    const forms = [
      shaped("bar", [1, 2, 3]),
      shaped("bar", [1, 2, 3, 4]),
      shaped("bar", [1, 2, 3, 21]),
      shaped("bar", [1, 2, 3, 20]),
      shaped("bar", [0, 2, 3, 100]),
      shaped("bar", [1, 2, 3, 4, 5, 21]),
      shaped("bar", [1, 2, 3, 4, 5, 6, 700]),
      shaped("bar", [1, 2], [3, 4]),
      shaped("line", [1, 2, 3, 4]),
      shaped("line", [1, 2, 3, 4, 5]),
      shaped("line", [1, 2, 3, 4], [1, 2, 3, 4]),
      shaped("line", [1, 2, 3, 4, 5], [1, 2, 3, 4, 5]),
      shaped("scatter", [1, 2, 3, 4], [1, 2, 3]),
      shaped("scatter", [1, 2, 3, 4], [1, 2, 3, 4]),
      shaped("pie", [1]),
    ];
    expect(forms).toEqual([
      "metrics",
      "chart",
      "metrics",
      "chart",
      "chart",
      "metrics",
      "chart",
      "chart",
      "metrics",
      "chart",
      "text table",
      "chart",
      "text table",
      "chart",
      "chart",
    ]);

    const fallback = (...rows: string[]) => ({
      table: ["**Readings**", "&#37;", rows.join("\n")].join("\n\n"),
    });
    const unlabelled = [readings("line", [1, 2], [3, 4]), readings("scatter", [1, 2])];
    expect(unlabelled.map((chart) => shapeChart({ ...chart, yLabel: "%" }))).toEqual([
      fallback(
        "|  | Series 0 | Series 1 |",
        "| --- | --- | --- |",
        "| P0 | 1 | 3 |",
        "| P1 | 2 | 4 |",
      ),
      fallback("|  | Series 0 |", "| --- | --- |", "| P0 | 1 |", "| P1 | 2 |"),
    ]);

    expect(
      shapeChart({
        type: "chart",
        id: "report-chart-2",
        title: "Rates",
        chartType: "bar",
        subtitle: "2025",
        caption: "Averages",
        highlight: "B",
        yLabel: "%",
        xLabel: "Bank",
        citationIds: ["source-1:revision-1"],
        series: [
          {
            name: "Rate",
            points: [
              { x: "A", y: 16 },
              { x: "B", y: 17 },
            ],
          },
        ],
      }),
    ).toEqual({
      type: "metrics",
      id: "report-chart-2",
      title: "Rates",
      subtitle: "2025 · Averages",
      items: [
        { label: "A", value: 16, unit: "%" },
        { label: "B", value: 17, unit: "%", current: true },
      ],
      citationIds: ["source-1:revision-1"],
    });
  });
});
