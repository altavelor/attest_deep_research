import { describe, expect, it } from "vitest";

import { formatResearchAnswerNote } from "@application/use-cases/research";
import { sanitizeAnswerArtifacts, type AnswerArtifact } from "@core/media";
import type { ResearchAnswer } from "@core/answer";
import { citation, markdownSource, metricsArtifact } from "../support/factories";

const answer: ResearchAnswer = {
  question: "How is solar capacity growing?",
  answer: "Capacity keeps rising.",
  citations: [],
  followUpQuestions: [],
  createdAt: "2026-08-02T10:00:00.000Z",
  artifacts: [
    {
      type: "image-gallery",
      id: "gallery_1",
      title: "Solar farms",
      images: [
        {
          id: "img_1",
          fullUrl: "https://upload.wikimedia.org/farm.jpg",
          alt: "A solar farm",
          sourceUrl: "https://commons.wikimedia.org/wiki/File:Farm.jpg",
          sourceLabel: "Wikimedia Commons · Jane",
          licenceName: "CC BY-SA 4.0",
          licensed: true,
        },
        {
          id: "img_2",
          fullUrl: "https://news.example.com/panel.png",
          alt: "Panels",
          sourceUrl: "https://news.example.com/article",
          sourceLabel: "Example News",
        },
      ],
    },
    {
      type: "chart",
      id: "chart_1",
      title: "Installed capacity",
      chartType: "line",
      xLabel: "Year",
      caption: "Source: cited report.",
      series: [
        {
          name: "GW",
          points: [
            { x: "2024", y: 100 },
            { x: "2025", y: 140 },
          ],
        },
      ],
    },
  ],
};

describe("saved note export", () => {
  const note = formatResearchAnswerNote(answer);

  it("exports image attribution and source links, never image bytes", () => {
    expect(note).toContain("## Solar farms");
    expect(note).toContain(
      "| A solar farm | [Wikimedia Commons · Jane](https://commons.wikimedia.org/wiki/File:Farm.jpg) | CC BY-SA 4.0 |",
    );
    expect(note).not.toContain("https://upload.wikimedia.org/farm.jpg");
    expect(note).not.toContain("base64");
  });

  it("never labels an unlicensed page image as licensed content", () => {
    expect(note).toContain(
      "| Panels | [Example News](https://news.example.com/article) | Page reference |",
    );
  });

  it("puts chart and block data where their markers stood and appends the rest", () => {
    const chart = answer.artifacts![1]!;
    const source = { ...markdownSource("Notes/rates.md"), title: "Rates <b>" };
    const placed = formatResearchAnswerNote({
      ...answer,
      citations: [citation("source-1:revision-1", source)],
      answer: [
        "Before.",
        "%%attest-artifact report-chart-1%%",
        "%%attest-artifact report-chart-1%%",
        "After.",
      ].join("\n\n"),
      artifacts: [
        { ...metricsArtifact("metrics_1"), citationIds: ["source-1:revision-1", "unknown"] },
        { ...chart, id: "report-chart-1" },
      ],
    });
    expect(placed).toContain(
      [
        "## Answer",
        "",
        "Before.",
        "",
        "**Installed capacity**",
        "",
        "| Year | GW |",
        "| --- | --- |",
        "| 2024 | 100 |",
        "| 2025 | 140 |",
        "",
        "Source: cited report.",
        "",
        "After.",
        "",
        "**Key rate**",
        "",
        "- Now: 16.62",
        "",
        "[[Notes/rates.md|Rates &lt;b>]]",
        "",
        "## Citations",
      ].join("\n"),
    );

    const embed = "![[private-note]]";
    const hostile = formatResearchAnswerNote({
      ...answer,
      artifacts: [
        {
          type: "chart",
          id: "report-chart-1",
          chartType: "line",
          title: embed,
          caption: embed,
          xLabel: embed,
          series: [{ name: embed, points: [{ x: embed, y: -0.00001 }] }],
        },
      ],
    });
    expect(hostile).not.toContain(embed);
    expect(hostile.match(/&#33;/gu)).toHaveLength(5);
    expect(hostile).toContain(" | -0.00001 |");
  });

  it("neutralizes markdown delimiters in untrusted attribution", () => {
    const embed = "![[private-note]]";
    const hostile = formatResearchAnswerNote({
      ...answer,
      artifacts: [
        {
          type: "image-gallery",
          id: "gallery_1",
          title: embed,
          images: [
            {
              id: "img_1",
              fullUrl: "https://cdn.example.com/a.png",
              alt: embed,
              licensed: true,
              licenceName: embed,
              sourceUrl: "https://evil.example/p|`)![track](https://evil.example/pixel.png?x=\\",
              sourceLabel: "Title [with] brackets",
            },
          ],
        },
      ],
    });

    expect(hostile).not.toContain("![track](");
    expect(hostile).not.toContain(embed);
    expect(hostile.match(/&#33;/gu)).toHaveLength(3);
    expect(hostile).toContain("Title &#91;\u2060with&#93; brackets");
    expect(hostile).toContain("/p%7c%60%29");
    expect(hostile).toContain("pixel.png?x=%5c)");
  });

  it("keeps a text-only answer unchanged", () => {
    const plain = formatResearchAnswerNote({ ...answer, artifacts: undefined });
    expect(plain).toContain("## Citations");
    expect(plain).not.toContain("## Solar farms");
  });
});

describe("saved chat round-trip", () => {
  it("restores artifacts through JSON persistence", () => {
    const blocks: AnswerArtifact[] = [
      {
        ...metricsArtifact("report-chart-1"),
        citationIds: ["source-1:revision-1"],
        calculation: { lines: ["16.62 − 16.18 = 0.44"] },
      },
      {
        type: "timeline",
        id: "report-chart-2",
        title: "History",
        items: [
          { at: "2024", title: "Opened" },
          { at: "2025-02-01", title: "Closed", detail: "For good" },
        ],
      },
      {
        type: "table",
        id: "report-chart-3",
        title: "Banks",
        columns: [{ label: "Bank" }, { label: "Rate", numeric: true }],
        rows: [["North", 16]],
        barColumn: 1,
      },
    ];
    const artifacts = [...answer.artifacts!, ...blocks];
    const restored = JSON.parse(JSON.stringify({ ...answer, artifacts })) as ResearchAnswer;
    expect(sanitizeAnswerArtifacts(restored.artifacts)).toEqual(artifacts);
  });

  it("loads a legacy answer without artifacts", () => {
    const legacy = JSON.parse(
      JSON.stringify({ ...answer, artifacts: undefined }),
    ) as ResearchAnswer;
    expect(legacy.artifacts).toBeUndefined();
    expect(sanitizeAnswerArtifacts(legacy.artifacts)).toBeUndefined();
  });

  it("drops artifacts a tampered chat file introduced", () => {
    const tampered = [
      { type: "image-gallery", id: "g", images: [{ id: "x", alt: "", sourceUrl: "" }] },
      { type: "html", id: "h", markup: "<script>alert(1)</script>" },
    ];
    expect(sanitizeAnswerArtifacts(tampered)).toBeUndefined();
  });
});
