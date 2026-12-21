import { vi } from "vitest";

import { HostRequestThrottle } from "@adapters/web/HostRequestThrottle";
import { WebImageDownloader } from "@adapters/web/images/WebImageDownloader";
import { WebPageFetcher } from "@adapters/web/WebPageFetcher";
import { pngBytes, webpLossyBytes } from "../support/imageBytes";

const URL_OK = "https://images.example.com/photo.png";

function respond(
  body: Uint8Array<ArrayBuffer> | string,
  contentType: string,
  status = 200,
): () => Response {
  return () =>
    new Response(body, {
      status,
      headers: { "content-type": contentType },
    });
}

async function download(
  reply: () => Response | Promise<Response>,
  options: { url?: string; maxBytes?: number; signal?: AbortSignal } = {},
) {
  const requestPage = vi.fn(async () => reply());
  const fetcher = new WebPageFetcher({
    requestPage,
    throttle: new HostRequestThrottle({ perHostIntervalMs: 0 }),
    defaultTimeoutMs: 1_000,
  });
  const downloader = new WebImageDownloader({ fetcher, maxBytes: options.maxBytes });
  const result = await downloader.download(options.url ?? URL_OK, { signal: options.signal });
  return { result, requestPage };
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

describe("WebImageDownloader", () => {
  it("returns the bytes with the header size and refuses what is not a supported image", async () => {
    const png = pngBytes(640, 480);
    const { result } = await download(respond(png, "image/png; charset=binary"));
    expect(result).toEqual({
      ok: true,
      image: { bytes: png, format: "png", width: 640, height: 480, finalUrl: URL_OK },
    });

    const refusals = [
      await download(respond("<svg/>", "image/svg+xml")),
      await download(respond(png, "application/octet-stream")),
      await download(respond("<html><body>login</body></html>", "image/png")),
    ].map((outcome) => outcome.result);
    expect(refusals).toEqual([
      {
        ok: false,
        code: "image-unsupported-format",
        message: "The image format is not supported.",
        retryable: false,
      },
      {
        ok: false,
        code: "image-not-image",
        message: "The response is not an image.",
        retryable: false,
      },
      {
        ok: false,
        code: "image-not-image",
        message: "The response is not the image its content type declares.",
        retryable: false,
      },
    ]);
  });

  it("refuses an image that is too large in bytes or pixels or whose size cannot be read", async () => {
    const results = [
      (await download(respond(pngBytes(10, 10, 200), "image/png"), { maxBytes: 100 })).result,
      (await download(respond(pngBytes(8001, 5000), "image/png"))).result,
      (await download(respond(pngBytes(0, 0), "image/png"))).result,
      (await download(respond(webpLossyBytes(0x4000, 16), "image/webp"))).result,
    ];
    expect((await download(respond(pngBytes(8000, 5000), "image/png"))).result.ok).toBe(true);
    expect(results).toEqual([
      {
        ok: false,
        code: "image-too-large",
        message: "The image is larger than the size limit.",
        retryable: false,
      },
      {
        ok: false,
        code: "image-too-large",
        message: "The image has more pixels than the limit allows.",
        retryable: false,
      },
      {
        ok: false,
        code: "image-undecodable",
        message: "The image header does not state a readable size.",
        retryable: false,
      },
      {
        ok: false,
        code: "image-undecodable",
        message: "The image header does not state a readable size.",
        retryable: false,
      },
    ]);
  });

  it("fails a private address before any request and marks only transient failures retryable", async () => {
    const privateAddress = await download(respond(pngBytes(8, 8), "image/png"), {
      url: "https://192.168.1.5/a.png",
    });
    expect(privateAddress.requestPage).not.toHaveBeenCalled();
    expect(privateAddress.result).toEqual({
      ok: false,
      code: "image-url-not-allowed",
      message: "The image URL is not allowed.",
      retryable: false,
    });

    const controller = new AbortController();
    const before = new AbortController();
    before.abort();
    const refused = vi.fn(() => new Response());
    await expect(download(refused, { signal: before.signal })).rejects.toThrow();
    expect(refused).not.toHaveBeenCalled();
    await expect(
      download(
        () => {
          controller.abort();
          throw abortError();
        },
        { signal: controller.signal },
      ),
    ).rejects.toThrow();

    const failures = [
      (await download(respond("", "text/html", 503))).result,
      (await download(respond("", "text/html", 429))).result,
      (await download(respond("", "text/html", 500))).result,
      (await download(respond("", "text/html", 404))).result,
      (
        await download(() => {
          throw abortError();
        })
      ).result,
      (
        await download(() => {
          throw new Error("offline");
        })
      ).result,
    ];
    expect(failures).toEqual([
      {
        ok: false,
        code: "image-download-failed",
        message: "The image server answered HTTP 503.",
        retryable: true,
      },
      {
        ok: false,
        code: "image-download-failed",
        message: "The image server answered HTTP 429.",
        retryable: true,
      },
      {
        ok: false,
        code: "image-download-failed",
        message: "The image server answered HTTP 500.",
        retryable: true,
      },
      {
        ok: false,
        code: "image-download-failed",
        message: "The image server answered HTTP 404.",
        retryable: false,
      },
      {
        ok: false,
        code: "image-download-failed",
        message: "The image download timed out.",
        retryable: true,
      },
      {
        ok: false,
        code: "image-download-failed",
        message: "The image could not be downloaded.",
        retryable: false,
      },
    ]);
  });
});
