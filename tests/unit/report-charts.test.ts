import {
  extractReportCharts,
  MAX_REPORT_CHART_CHARS,
} from "@core/research/deepResearch/reportCharts";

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
      .padEnd(MAX_REPORT_CHART_CHARS);
    const chart = chartFence(body);
    const markdown = `Answer\n\n${example}\n\n${chart}\n\n## Next section\n`;
    const result = extractReportCharts(markdown, [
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
    expect(extractReportCharts(quoted, ["Interval [12, 18]."]).markdown).toBe(
      "> Before.\r\n>\r\n> After.",
    );
    const siblingItems = [
      "> > - Before.",
      "> >   ~~~attest-chart",
      `> >   ${chartInput([12, 18])}`,
      "> >   ~~~",
      "> > - After.",
    ].join("\n");
    const nested = extractReportCharts(siblingItems, ["Interval [12, 18]."]);
    expect.soft(nested.markdown).toBe("> > - Before.\n> >\n> > - After.");
    expect(nested.charts).toHaveLength(1);
    expect(result.charts).toMatchObject([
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
      ["ungrounded", chartFence(chartInput([7, 999]))],
      ["wrong sign", chartFence(chartInput([7, -45]))],
      ["year then separate count", chartFence(chartInput([7, 2023125]))],
      ["mixed grouping", chartFence(chartInput([7, 12345678]))],
      ["citation digits", chartFence(chartInput([7, 911]))],
      ["short citation alias digits", chartFence(chartInput([7, 74]))],
      ["short evidence label digits", chartFence(chartInput([7, 31]))],
      ["rounded whole number", chartFence(chartInput([7, 9007199254740992]))],
      ["rounded fraction", chartFence(chartInput([7, 0.3]))],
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
      ["negative zero does not ground zero", chartFence(chartInput([7, 0]))],
      ["unpersistable negative zero", chartFence(chartInput([7, 0]).replace('"y":0', '"y":-0'))],
      [
        "unpersistable negative-zero coordinate",
        chartFence(chartInput([7, 125]).replace('"x":2020', '"x":-0')),
      ],
      ["invalid pie", chartFence(chartInput([7, -125], "pie"))],
      ["too few points", chartFence(chartInput([7]))],
      ["malformed JSON", chartFence("{invalid")],
      [
        "unescaped JSON tab",
        chartFence(chartInput([7, 125]).replace("Annual readings", "Annual\treadings")),
      ],
      ["non-object JSON", chartFence("[]")],
      ["oversized", chartFence(chartInput([7, 125]).padEnd(MAX_REPORT_CHART_CHARS + 1))],
      ["unclosed", `~~~attest-chart\r\n${chartInput([7, 125])}`],
    ] as const;

    for (const [reason, fence, source = finding] of rejected) {
      expect.soft(extractReportCharts(`Answer.\n${fence}`, [source]), reason).toEqual({
        markdown: "Answer.\n",
        charts: [],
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

    const result = extractReportCharts(markdown, ["1 and 2."]);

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
    expect(result.charts.map(({ id }) => id)).toEqual(["report-chart-1"]);
  });

  it("considers only the first three chart fences and numbers accepted artifacts in order", () => {
    const fence = chartFence(chartInput([1, 2]));
    const allValid = extractReportCharts(Array<string>(4).fill(fence).join("\n"), ["1 and 2."]);
    expect(allValid.markdown).toBe(
      [1, 2, 3].map((number) => `\n%%attest-artifact report-chart-${number}%%\n\n`).join(""),
    );
    expect(allValid.rejected).toBe(1);
    expect(allValid.charts.map(({ id }) => id)).toEqual([
      "report-chart-1",
      "report-chart-2",
      "report-chart-3",
    ]);

    const withRejected = extractReportCharts(
      [chartFence("{invalid"), fence, fence, fence].join("\n"),
      ["1 and 2."],
    );
    expect(withRejected.rejected).toBe(2);
    expect(withRejected.charts.map(({ id }) => id)).toEqual(["report-chart-1", "report-chart-2"]);
  });
});
