import {
  findReportImages,
  REPORT_IMAGE_TIMEOUT_MS,
} from "@application/use-cases/research/deep-research/reportImages";
import { ARTIFACT_LIMITS, isAnswerArtifact, type ImageCandidate } from "@core/media";
import { imageSearchSource, providerImage } from "../support/imageSearch";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal());
});

describe("report image search", () => {
  it("redacts and broadens queries, ranks safe matches and alternates queries within the gallery cap", async () => {
    const search = vi.fn(async (query: string) =>
      query === "blue whale"
        ? [
            providerImage("unsafe-attribution", "Blue whale", { sourceUrl: "https://127.0.0.1/" }),
            providerImage("oversize-attribution", "Blue whale", {
              sourceUrl: `https://photos.example.org/${"g".repeat(2048)}`,
            }),
            providerImage("unsafe-image", "Blue whale", { fullUrl: "https://127.0.0.1/photo.jpg" }),
            providerImage("unrelated", "Kitchen"),
            providerImage("one", "Blue whale"),
            providerImage("three", "Blue whale"),
            providerImage("five", "Blue whale"),
          ]
        : query === "polar bear"
          ? [
              providerImage("one", "Polar bear"),
              providerImage("two", "Polar bear", { licenceUrl: "https://127.0.0.1/licence" }),
              providerImage("four", "Polar bear", {
                licenceUrl: "https://licences.example.org/by.html",
              }),
            ]
          : [],
    );
    const failing = imageSearchSource(async () => {
      throw new Error("Provider is unavailable");
    });
    const heading = "t".repeat(ARTIFACT_LIMITS.titleLength);

    const gallery = await findReportImages(
      { enabledImageSources: () => [failing, imageSearchSource(search)] },
      [{ query: "blue whale password:hunter2", title: heading + "t" }, { query: "polar bear" }],
    );

    expect(isAnswerArtifact(gallery)).toBe(true);
    expect(gallery).toMatchObject({ id: "report-gallery-1", title: heading });
    expect(
      gallery?.images.map(({ id, sourceUrl, licenceName }) => [id, sourceUrl, licenceName]),
    ).toEqual(
      ["one", "two", "three", "four"].map((name, index) => [
        `report-image-${index + 1}`,
        `https://photos.example.org/${name}`,
        "CC BY",
      ]),
    );
    expect(gallery?.images.map(({ licenceUrl }) => licenceUrl)).toEqual([
      "https://creativecommons.org/licenses/by/4.0/",
      undefined,
      "https://creativecommons.org/licenses/by/4.0/",
      "https://licences.example.org/by.html",
    ]);
    expect(search.mock.calls.map(([query]) => query)).toEqual([
      "blue whale password=[redacted]",
      "polar bear",
      "blue whale",
    ]);
  });

  it("keeps results before the deadline and clears the gallery on stop or when no source answers", async () => {
    const request = [{ query: "blue whale" }];
    const resolved = imageSearchSource(async () => [providerImage("whale", "Blue whale")]);
    const stalled = imageSearchSource(vi.fn(() => new Promise<ImageCandidate[]>(() => undefined)));
    const failing = imageSearchSource(async () => {
      throw new Error("Provider is unavailable");
    });
    const stop = new AbortController();

    expect(await findReportImages({ enabledImageSources: () => [failing] }, request)).toBeNull();
    expect(
      await runPastDeadline(REPORT_IMAGE_TIMEOUT_MS, () =>
        findReportImages({ enabledImageSources: () => [stalled] }, request),
      ),
    ).toBeNull();
    expect(
      await runPastDeadline(REPORT_IMAGE_TIMEOUT_MS, () =>
        findReportImages({ enabledImageSources: () => [stalled, resolved] }, request),
      ),
    ).toMatchObject({ images: [{ alt: "Blue whale" }] });

    const stoppingSource = imageSearchSource(async () => {
      stop.abort();
      return [providerImage("late", "Blue whale")];
    });
    const stopped = await findReportImages(
      { enabledImageSources: () => [resolved, stalled, stoppingSource] },
      request,
      stop.signal,
    );
    expect(stopped).toBeNull();
    expect(
      vi.mocked(stalled.searchImages).mock.calls.every(([, options]) => options?.signal?.aborted),
    ).toBe(true);
  });
});
