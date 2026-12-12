import { describe, expect, it } from "vitest";

import {
  chartDataTable,
  isAnswerArtifact,
  sanitizeAnswerArtifacts,
  toAnswerImage,
  validateChartInput,
  validateImageUrl,
  isSafeVaultImagePath,
  hasDisplayableDimensions,
  imageFormatFromMimeType,
  imageFormatFromPath,
  isPublicHttpsUrl,
  ARTIFACT_LIMITS,
  imageQueryVariants,
  mimeTypeForFormat,
  type AnswerArtifact,
  type ChartArtifact,
  type ImageCandidate,
} from "@core/media";
import type { ResearchAnswer } from "@core/answer";

const gallery: AnswerArtifact = {
  type: "image-gallery",
  id: "g1",
  title: "Examples",
  images: [
    {
      id: "img1",
      fullUrl: "https://upload.wikimedia.org/a/b.jpg",
      alt: "A cat",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:B.jpg",
      sourceLabel: "Wikimedia Commons",
    },
  ],
};

describe("answer artifact contracts", () => {
  it("keeps text-only answers valid without artifacts", () => {
    const answer: ResearchAnswer = {
      question: "q",
      answer: "text",
      citations: [],
      followUpQuestions: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(answer.artifacts).toBeUndefined();
    expect(sanitizeAnswerArtifacts(undefined)).toBeUndefined();
  });

  it("accepts a well-formed gallery and chart", () => {
    expect(isAnswerArtifact(gallery)).toBe(true);
    const chart: ChartArtifact = {
      type: "chart",
      id: "c1",
      title: "Growth",
      chartType: "line",
      series: [{ name: "A", points: [{ x: "2024", y: 1 }] }],
    };
    expect(isAnswerArtifact(chart)).toBe(true);
  });

  it("drops malformed artifacts instead of failing the answer", () => {
    const artifacts = sanitizeAnswerArtifacts([
      gallery,
      { type: "chart", id: "c", title: "t", chartType: "pyramid", series: [] },
      { type: "image-gallery", id: "g", images: [] },
      "not an object",
    ]);
    expect(artifacts).toEqual([gallery]);
  });

  it("accepts a gallery up to the image limit and rejects one above it", () => {
    const images = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...gallery.images[0]!, id: `img${index}` }));
    expect(isAnswerArtifact({ ...gallery, images: images(ARTIFACT_LIMITS.galleryImages) })).toBe(
      true,
    );
    expect(
      isAnswerArtifact({ ...gallery, images: images(ARTIFACT_LIMITS.galleryImages + 1) }),
    ).toBe(false);
  });

  it("keeps a bounded document fingerprint on the vault source", () => {
    const withVault = (vaultSource: unknown) => ({
      type: "image-gallery",
      id: "g4",
      images: [
        {
          id: "img1",
          vaultSource,
          alt: "Figure",
          sourceUrl: "docs/report.pdf",
          sourceLabel: "report.pdf",
        },
      ],
    });
    const base = { documentPath: "docs/report.pdf", locator: "page:1:0" };
    expect(isAnswerArtifact(withVault({ ...base, contentHash: "abc" }))).toBe(true);
    expect(isAnswerArtifact(withVault(base))).toBe(true);
    expect(isAnswerArtifact(withVault({ ...base, contentHash: "x".repeat(200) }))).toBe(false);
    expect(isAnswerArtifact(withVault({ ...base, contentHash: 7 }))).toBe(false);
  });

  it("rejects a series that repeats a point label", () => {
    const chart = (points: unknown) => ({
      type: "chart",
      id: "c9",
      title: "Split",
      chartType: "pie",
      series: [{ name: "s", points }],
    });
    expect(
      isAnswerArtifact(
        chart([
          { x: "Other", y: 1 },
          { x: "Other", y: 2 },
        ]),
      ),
    ).toBe(false);
    expect(
      isAnswerArtifact(
        chart([
          { x: "Other", y: 1 },
          { x: "Rest", y: 2 },
        ]),
      ),
    ).toBe(true);
  });

  it("reapplies pie constraints to persisted charts", () => {
    const pie = (series: unknown) => ({
      type: "chart",
      id: "c1",
      title: "Share",
      chartType: "pie",
      series,
    });
    expect(isAnswerArtifact(pie([{ name: "s", points: [{ x: "A", y: 1 }] }]))).toBe(true);
    expect(
      isAnswerArtifact(
        pie([
          { name: "s", points: [{ x: "A", y: 1 }] },
          { name: "t", points: [{ x: "B", y: 1 }] },
        ]),
      ),
    ).toBe(false);
    expect(isAnswerArtifact(pie([{ name: "s", points: [{ x: "A", y: -1 }] }]))).toBe(false);
    expect(isAnswerArtifact(pie([{ name: "s", points: [{ x: "A", y: 0 }] }]))).toBe(false);
  });

  it("rejects persisted images whose source or hotlink is not a safe url", () => {
    const withSource = (image: Record<string, unknown>): AnswerArtifact => ({
      type: "image-gallery",
      id: "g2",
      images: [{ ...gallery.images[0]!, ...image }],
    });

    expect(isAnswerArtifact(withSource({ sourceUrl: "javascript:alert(1)" }))).toBe(false);
    expect(isAnswerArtifact(withSource({ sourceUrl: "http://example.com/page" }))).toBe(false);
    expect(isAnswerArtifact(withSource({ sourceUrl: "https://127.0.0.1/page" }))).toBe(false);
    expect(isAnswerArtifact(withSource({ fullUrl: "javascript:alert(1)" }))).toBe(false);
    expect(
      isAnswerArtifact(withSource({ licenceUrl: "javascript:alert(1)", licenceName: "CC" })),
    ).toBe(false);
    expect(
      sanitizeAnswerArtifacts([withSource({ sourceUrl: "javascript:alert(1)" })]),
    ).toBeUndefined();
  });

  it("keeps a vault-backed image whose source is its contained document", () => {
    const local = {
      type: "image-gallery",
      id: "g3",
      images: [
        {
          id: "img1",
          vaultSource: { documentPath: "docs/report.pdf", locator: "page:1:0" },
          alt: "Figure",
          sourceUrl: "docs/report.pdf",
          sourceLabel: "report.pdf",
        },
      ],
    };
    expect(isAnswerArtifact(local)).toBe(true);
    expect(
      isAnswerArtifact({
        ...local,
        images: [{ ...local.images[0]!, sourceUrl: "../outside/report.pdf" }],
      }),
    ).toBe(false);
  });
});

describe("image url and path policy", () => {
  it("normalizes declared image formats without trusting unsupported values", () => {
    expect(imageFormatFromMimeType(" IMAGE/JPG; charset=binary ")).toBe("jpeg");
    expect(imageFormatFromMimeType("image/svg+xml")).toBeUndefined();
    expect(imageFormatFromMimeType(undefined)).toBeUndefined();
    expect(imageFormatFromPath("Photos/Cover.JFIF?download=1#top")).toBe("jpeg");
    expect(imageFormatFromPath("Photos/no-extension")).toBeUndefined();
    expect(imageFormatFromPath(undefined)).toBeUndefined();
    expect(mimeTypeForFormat("webp")).toBe("image/webp");
  });

  it("exposes a boolean public-URL guard for untrusted optional values", () => {
    expect(isPublicHttpsUrl("https://cdn.example.com/photo.png#fragment")).toBe(true);
    expect(isPublicHttpsUrl("https://127.0.0.1/photo.png")).toBe(false);
    expect(isPublicHttpsUrl({ url: "https://cdn.example.com/photo.png" })).toBe(false);
  });

  it.each([
    ["http://example.com/a.png", "insecure-protocol"],
    ["data:image/png;base64,AAAA", "blocked-protocol"],
    ["javascript:alert(1)", "blocked-protocol"],
    ["https://user:pass@example.com/a.png", "credentials-not-allowed"],
    ["https://localhost/a.png", "local-hostname"],
    ["https://192.168.0.5/a.png", "non-public-address"],
    ["https://0.1.2.3/a.png", "non-public-address"],
    ["https://10.1.2.3/a.png", "non-public-address"],
    ["https://127.1.2.3/a.png", "non-public-address"],
    ["https://169.254.1.3/a.png", "non-public-address"],
    ["https://172.16.1.3/a.png", "non-public-address"],
    ["https://224.1.2.3/a.png", "non-public-address"],
    ["https://[::1]/a.png", "non-public-address"],
    ["https://[::]/a.png", "non-public-address"],
    ["https://[fe80::1]/a.png", "non-public-address"],
    ["https://[fd12:3456::1]/a.png", "non-public-address"],
    ["https://[ff02::1]/a.png", "non-public-address"],
    ["https://[::ffff:127.0.0.1]/a.png", "non-public-address"],
    ["https://[64:ff9b::7f00:1]/a.png", "non-public-address"],
    ["https://[fe80:0:0:0:0:0:0:1]/a.png", "non-public-address"],
    ["https://[not:an:address]/a.png", "invalid-url"],
    ["https://example.com/logo.svg", "unsupported-format"],
    ["not a url", "invalid-url"],
  ])("rejects %s", (url, reason) => {
    const result = validateImageUrl(url);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe(reason);
  });

  it("accepts a public ipv6 image host", () => {
    expect(validateImageUrl("https://[2606:4700::1]/a.png").ok).toBe(true);
    expect(validateImageUrl("https://[::ffff:93.184.216.34]/a.png").ok).toBe(true);
  });

  it("accepts public IPv4 and rejects mapped private IPv4 addresses", () => {
    expect(validateImageUrl("https://93.184.216.34/a.png").ok).toBe(true);
    expect(validateImageUrl("https://172.32.1.3/a.png").ok).toBe(true);
    expect(validateImageUrl("https://[::ffff:10.0.0.1]/a.png")).toMatchObject({
      ok: false,
      reason: "non-public-address",
    });
  });

  it("accepts a public https image url and strips the fragment", () => {
    const result = validateImageUrl("https://example.com/photo.JPG#frag");
    expect(result).toEqual({ ok: true, url: "https://example.com/photo.JPG" });
  });

  it("accepts extensionless CDN urls", () => {
    expect(validateImageUrl("https://images.example.com/render/abcdef").ok).toBe(true);
  });

  it.each([
    ["notes/a.png", true],
    ["../secret.png", false],
    ["/abs/a.png", false],
    [".attest/x.png", false],
    ["c:\\a.png", false],
  ])("vault path %s containment is %s", (path, expected) => {
    expect(isSafeVaultImagePath(path)).toBe(expected);
  });

  it("rejects tracking-pixel dimensions and decompression bombs", () => {
    expect(hasDisplayableDimensions(1, 1)).toBe(false);
    expect(hasDisplayableDimensions(40_000, 40_000)).toBe(false);
    expect(hasDisplayableDimensions(800, 600)).toBe(true);
    expect(hasDisplayableDimensions(undefined, undefined)).toBe(true);
  });
});

describe("candidate normalization", () => {
  const base: ImageCandidate = {
    id: "cand1",
    origin: "provider",
    fullUrl: "https://example.com/a.png",
    alt: "Alt text",
    sourceUrl: "https://example.com/page",
    sourceLabel: "Example",
  };

  it("keeps licence metadata only when the provider marked the image licensed", () => {
    expect(
      toAnswerImage({
        ...base,
        licenceName: "CC BY 4.0",
        licenceUrl: "https://cc/by",
        licensed: true,
      }),
    ).toMatchObject({ licenceName: "CC BY 4.0", licensed: true });
    expect(toAnswerImage({ ...base, licenceName: "CC BY 4.0" })).not.toHaveProperty("licenceName");
  });

  it("drops candidates without a usable location", () => {
    expect(toAnswerImage({ ...base, fullUrl: "http://example.com/a.png" })).toBeUndefined();
  });

  it("keeps a contained vault source and falls back to the document as attribution", () => {
    const image = toAnswerImage({
      id: "v1",
      origin: "document",
      vaultSource: { documentPath: "docs/report.pdf", locator: "page:2:0" },
      alt: "Figure",
      sourceUrl: "docs/report.pdf",
      sourceLabel: "report.pdf",
    });
    expect(image).toMatchObject({
      vaultSource: { documentPath: "docs/report.pdf", locator: "page:2:0" },
      sourceUrl: "docs/report.pdf",
    });
  });

  it("rejects traversal vault paths", () => {
    expect(
      toAnswerImage({
        id: "v2",
        origin: "document",
        vaultSource: { documentPath: "../outside.pdf", locator: "x" },
        alt: "",
        sourceUrl: "../outside.pdf",
        sourceLabel: "outside",
      }),
    ).toBeUndefined();
  });
});

describe("image query shaping", () => {
  it("drops medium words so a natural-language query can still match", () => {
    expect(imageQueryVariants("схема солнечной системы планеты")).toEqual([
      "схема солнечной системы планеты",
      "солнечной системы планеты",
      "солнечной системы",
    ]);
  });

  it("keeps the query when every word is a medium word", () => {
    expect(imageQueryVariants("диаграмма схема")).toEqual(["диаграмма схема"]);
  });

  it("does not repeat a variant for an already short query", () => {
    expect(imageQueryVariants("solar system")).toEqual(["solar system"]);
  });

  it("caps a long query to its leading content terms", () => {
    expect(imageQueryVariants("photo of a red fox in deep winter snow")).toEqual([
      "photo of a red fox in deep winter snow",
      "of a red fox",
      "of a",
    ]);
  });

  it("returns nothing for an empty query", () => {
    expect(imageQueryVariants("   ")).toEqual([]);
  });
});

describe("chart validation", () => {
  it("accepts a bounded chart with the optional presentation fields", () => {
    const points = [
      { x: "Q1", y: 10 },
      { x: "Q2", y: 12 },
    ];
    const result = validateChartInput({
      title: "Revenue",
      subtitle: "s".repeat(201),
      chartType: "bar",
      variant: "dumbbell",
      highlight: "Q2",
      xLabel: "Quarter",
      series: [
        { name: "2025", points },
        { name: "2026", points },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      value: { subtitle: "s".repeat(200), variant: "dumbbell", highlight: "Q2" },
    });
    if (!result.ok) return;
    const chart = { ...result.value, id: "chart" };
    expect(isAnswerArtifact(chart)).toBe(true);
    for (const broken of [
      { subtitle: "s".repeat(201) },
      { variant: "stacked" },
      { highlight: 2 },
    ]) {
      expect(isAnswerArtifact({ ...chart, ...broken })).toBe(false);
    }
  });

  it.each([
    ["stacked", 2],
    ["dumbbell", 1],
  ])("refuses the variant %s over %i series", (variant, seriesCount) => {
    const series = ["2025", "2026"]
      .slice(0, seriesCount)
      .map((name) => ({ name, points: [{ x: "Q1", y: 1 }] }));
    expect(validateChartInput({ title: "t", chartType: "bar", variant, series })).toMatchObject({
      ok: false,
      code: "invalid-variant",
      message: expect.stringContaining("same categories"),
    });
  });

  it.each([
    [{ title: "", chartType: "bar", series: [] }, "invalid-title"],
    [{ title: "t", chartType: "donut", series: [] }, "invalid-chart-type"],
    [{ title: "t", chartType: "bar", series: [] }, "invalid-series"],
    [
      {
        title: "t",
        chartType: "bar",
        series: [{ name: "a", points: [{ x: "1", y: Number.NaN }] }],
      },
      "invalid-point",
    ],
    [
      {
        title: "t",
        chartType: "bar",
        series: [
          { name: "a", points: [{ x: "1", y: 1 }] },
          { name: "b", points: [{ x: "1", y: 1 }] },
          { name: "c", points: [{ x: "1", y: 1 }] },
          { name: "d", points: [{ x: "1", y: 1 }] },
          { name: "e", points: [{ x: "1", y: 1 }] },
        ],
      },
      "too-many-series",
    ],
    [
      {
        title: "t",
        chartType: "bar",
        series: [
          {
            name: "a",
            points: Array.from({ length: 51 }, (_, index) => ({ x: index, y: 1 })),
          },
        ],
      },
      "too-many-points",
    ],
    [
      { title: "t", chartType: "pie", series: [{ name: "a", points: [{ x: "1", y: 0 }] }] },
      "invalid-pie",
    ],
    [
      {
        title: "t",
        chartType: "pie",
        series: [
          { name: "a", points: [{ x: "1", y: 1 }] },
          { name: "b", points: [{ x: "1", y: 1 }] },
        ],
      },
      "invalid-pie",
    ],
    [
      {
        title: "t",
        chartType: "pie",
        series: [
          {
            name: "a",
            points: [
              { x: "Other", y: 1 },
              { x: "Other", y: 2 },
            ],
          },
        ],
      },
      "duplicate-point",
    ],
  ])("rejects invalid input (%#)", (input, code) => {
    const result = validateChartInput(input as Record<string, unknown>);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe(code);
  });

  it.each([
    [
      {
        title: "t",
        chartType: "bar",
        series: [
          { name: "same", points: [{ x: "Q1", y: 1 }] },
          { name: "same", points: [{ x: "Q1", y: 2 }] },
        ],
      },
      "duplicate-series",
    ],
    [
      { title: "t", chartType: "bar", series: [{ name: "", points: [{ x: "Q1", y: 1 }] }] },
      "invalid-series-name",
    ],
    [
      { title: "t", chartType: "bar", series: [{ name: "A", points: [{ x: {}, y: 1 }] }] },
      "invalid-point",
    ],
    [
      { title: "t", chartType: "pie", series: [{ name: "A", points: [{ x: "bad", y: -1 }] }] },
      "invalid-pie",
    ],
  ])("rejects malformed series data (%#)", (input, code) => {
    const result = validateChartInput(input as Record<string, unknown>);
    expect(result).toMatchObject({ ok: false, code });
  });

  it("normalizes optional labels and escapes table cells for accessible export", () => {
    const result = validateChartInput({
      title: "  Revenue\n report  ",
      chartType: "line",
      xLabel: "  Period ",
      caption: "  Values | are estimates ",
      series: [{ name: "A | B", points: [{ x: "Q|1", y: 1.234567 }] }],
    });
    expect(result).toMatchObject({
      ok: true,
      value: { title: "Revenue report", xLabel: "Period", caption: "Values | are estimates" },
    });
    if (!result.ok) return;

    expect(chartDataTable({ ...result.value, id: "chart" })).toContain("| Period | A \\| B |");
    expect(chartDataTable({ ...result.value, id: "chart" })).toContain("| Q\\|1 | 1.2346 |");
  });

  it("renders an equivalent data table", () => {
    const chart: ChartArtifact = {
      type: "chart",
      id: "c",
      title: "Revenue",
      chartType: "bar",
      xLabel: "Quarter",
      series: [
        {
          name: "2025",
          points: [
            { x: "Q1", y: 10 },
            { x: "Q2", y: 12.5 },
          ],
        },
        { name: "2026", points: [{ x: "Q1", y: 11 }] },
      ],
    };
    expect(chartDataTable(chart)).toBe(
      [
        "| Quarter | 2025 | 2026 |",
        "| --- | --- | --- |",
        "| Q1 | 10 | 11 |",
        "| Q2 | 12.5 |  |",
      ].join("\n"),
    );
  });
});
