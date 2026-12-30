import { describe, expect, it, vi } from "vitest";

import { HostRequestThrottle } from "@adapters/web/HostRequestThrottle";
import { WebPdfDocumentSource } from "@adapters/web/WebPdfDocumentSource";
import { WebPageFetcher } from "@adapters/web/WebPageFetcher";
import { eventually } from "../support/async";

function pdf(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  bytes.set(new TextEncoder().encode("%PDF-"));
  return bytes;
}

function setup(
  reply: (url: string) => Response | Promise<Response>,
  maxBytes = 1_000,
): { source: WebPdfDocumentSource; requestPage: ReturnType<typeof vi.fn> } {
  const requestPage = vi.fn(async (url: string) => reply(url));
  const fetcher = new WebPageFetcher({
    requestPage,
    throttle: new HostRequestThrottle({ perHostIntervalMs: 0 }),
    defaultTimeoutMs: 1_000,
  });
  return { source: new WebPdfDocumentSource({ fetcher, maxBytes }), requestPage };
}

const served =
  (bytes: Uint8Array<ArrayBuffer>, contentType = "application/pdf") =>
  () =>
    new Response(bytes, { headers: { "content-type": contentType } });
const web = (name: string, fileBytes: number) => ({
  kind: "web" as const,
  url: `https://docs.example.com/${name}.pdf`,
  fileBytes,
});

describe("WebPdfDocumentSource", () => {
  it("keeps two documents within the cap, reports a changed length and frees everything on dispose", async () => {
    const roomy = setup(served(pdf(40)));
    for (const name of ["a", "b", "c", "a"]) await roomy.source.load(web(name, 40));
    expect(roomy.requestPage).toHaveBeenCalledTimes(4);

    const { source, requestPage } = setup(
      (url) =>
        new Response(pdf(url.includes("big") ? 80 : 40), {
          headers: { "content-type": "application/pdf" },
        }),
      100,
    );

    expect(await source.load(web("a", 40))).toMatchObject({ ok: true });
    expect(await source.load(web("a", 40))).toMatchObject({ ok: true });
    expect(requestPage).toHaveBeenCalledTimes(1);
    await source.load(web("b", 40));
    await source.load(web("c", 40));
    await source.load(web("a", 40));
    expect(requestPage).toHaveBeenCalledTimes(4);
    await source.load(web("c", 40));
    expect(requestPage).toHaveBeenCalledTimes(4);

    await source.load(web("big", 80));
    await source.load(web("c", 40));
    expect(requestPage).toHaveBeenCalledTimes(6);

    expect(await source.load(web("a", 39))).toEqual({
      ok: false,
      code: "document-changed",
      message: "The PDF changed after its pages were listed.",
    });
    source.dispose();
    await source.load(web("c", 40));
    expect(requestPage).toHaveBeenCalledTimes(8);
  });

  it("fails with document-unavailable and its message for what cannot be downloaded", async () => {
    const unavailable = (message: string) => ({
      ok: false,
      code: "document-unavailable",
      message,
    });
    const refused = setup(served(pdf(40)));
    expect(await refused.source.load({ ...web("a", 40), url: "https://127.0.0.1/a.pdf" })).toEqual(
      unavailable("The PDF address is not allowed."),
    );
    expect(refused.requestPage).not.toHaveBeenCalled();
    expect(await refused.source.load({ kind: "vault", path: "a.pdf" })).toEqual(
      unavailable("Only web PDFs are loaded here."),
    );

    expect(
      await setup(() => new Response("gone", { status: 404 })).source.load(web("a", 4)),
    ).toEqual(unavailable("The PDF could not be downloaded."));
    expect(await setup(served(pdf(40)), 30).source.load(web("a", 40))).toEqual(
      unavailable("The PDF is larger than the plugin loads."),
    );
    expect(
      await setup(served(new TextEncoder().encode("<html>login</html>"))).source.load(web("a", 18)),
    ).toEqual(unavailable("The address no longer serves a PDF."));
    expect(
      await setup(served(pdf(40), "application/octet-stream")).source.load({
        ...web("a", 40),
        url: "https://docs.example.com/download?id=1",
      }),
    ).toEqual(unavailable("The address no longer serves a PDF."));
    expect(
      await setup(served(pdf(40))).source.load(web("a", 40), { signal: AbortSignal.abort() }),
    ).toEqual(unavailable("Loading the PDF was cancelled."));
  });

  it("shares one download between calls, lets a cancelled caller leave and stops the download on dispose", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { source, requestPage } = setup(async () => {
      await gate;
      return new Response(pdf(40), { headers: { "content-type": "application/pdf" } });
    });
    const cancelled = {
      ok: false,
      code: "document-unavailable",
      message: "Loading the PDF was cancelled.",
    };
    const controller = new AbortController();

    const leaving = source.load(web("a", 40), { signal: controller.signal });
    const staying = source.load(web("a", 40));
    controller.abort();
    expect(await leaving).toEqual(cancelled);
    release();
    expect(await staying).toMatchObject({ ok: true });
    expect(requestPage).toHaveBeenCalledTimes(1);

    let hold!: () => void;
    const held = new Promise<void>((resolve) => (hold = resolve));
    const stopped = setup(async () => {
      await held;
      return new Response(pdf(40), { headers: { "content-type": "application/pdf" } });
    });
    const pending = stopped.source.load(web("a", 40));
    await eventually(() => expect(stopped.requestPage).toHaveBeenCalled());
    stopped.source.dispose();
    expect(await pending).toEqual(cancelled);
    hold();
    await stopped.source.load(web("a", 40));
    expect(stopped.requestPage).toHaveBeenCalledTimes(2);
  });

  it("does not download a document that failed again until disposed", async () => {
    const { source, requestPage } = setup(() => new Response("gone", { status: 404 }));

    const first = await source.load(web("a", 40));
    expect(await source.load(web("a", 40))).toEqual(first);
    expect(requestPage).toHaveBeenCalledTimes(1);
    source.dispose();
    await source.load(web("a", 40));

    expect(requestPage).toHaveBeenCalledTimes(2);
  });
});
