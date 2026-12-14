import { PageQuestionReader } from "@adapters/research-tools/web/PageQuestionReader";
import type { PageExtractor, PageExtractRequest, PageExtractResult } from "@application/ports";
import { deferred } from "../support/subAgentSessions";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function setup(
  reply: (request: PageExtractRequest, call: number) => Promise<PageExtractResult> = async () => ({
    passages: [],
  }),
) {
  const requests: PageExtractRequest[] = [];
  const extractor: PageExtractor = {
    extract: (request) => reply(request, requests.push(request)),
  };
  return { requests, reader: new PageQuestionReader(extractor, "Why?") };
}

const page = (text: string, id = "web:a", version = "first") => ({ evidenceId: id, version, text });
const running = () => new AbortController().signal;

describe("PageQuestionReader", () => {
  it.each([
    ["a page at the part size", "x".repeat(60_000), 1, 60_000],
    ["a page one character over it", "x".repeat(60_001), 2, 60_001],
    ["a page of words that just fits four parts", "word ".repeat(48_000), 4, 240_000],
    ["a page too long for four parts", "x".repeat(240_001), 4, 240_000],
  ])("reads %s in consecutive parts", async (_, text, parts, readChars) => {
    const run = setup();

    const reading = await run.reader.read(page(text), 8, running());

    expect(reading).toMatchObject({ partsRead: parts, readChars });
    expect(reading).not.toHaveProperty("failure");
    expect(run.requests.map((request) => request.text).join("")).toBe(text.slice(0, readChars));
    expect(run.requests[0]).toMatchObject({ task: "Why?", kind: "question", maxExtracts: 8 });
  });

  it("takes a quote of every part in turn", async () => {
    const run = setup(async (_, call) => ({ passages: [`${call}a`, `${call}b`] }));

    const reading = await run.reader.read(page("x".repeat(60_001)), 8, running());

    expect(reading.candidates).toEqual(["1a", "2a", "1b", "2b"]);
  });

  it.each([
    ["throws", () => Promise.reject(new Error("down")), "error"],
    ["does not answer in time", () => new Promise<never>(() => {}), "timeout"],
  ])("stops at a part whose call %s and keeps the earlier ones", async (_, broken, failure) => {
    const run = setup((_request, call) =>
      call === 2 ? broken() : Promise.resolve({ passages: ["kept"] }),
    );

    const reading = await runPastDeadline(30_000, () =>
      run.reader.read(page("x".repeat(180_000)), 8, running()),
    );

    expect(reading).toEqual({ candidates: ["kept"], partsRead: 1, readChars: 60_000, failure });
    expect(run.requests).toHaveLength(2);
  });

  it("reads a version of a page once", async () => {
    const run = setup();

    await run.reader.read(page("text"), 8, running());
    await run.reader.read(page("text"), 5, running());
    expect(run.requests).toHaveLength(1);
    await run.reader.read(page("text", "web:a", "second"), 8, running());

    expect(run.requests).toHaveLength(2);
  });

  it("runs three calls at once and ends them all when the run stops", async () => {
    const stop = new AbortController();
    const started = deferred<void>();
    const run = setup((_request, call) => {
      if (call === 3) started.resolve();
      return new Promise<never>(() => {});
    });

    const readings = ["a", "b", "c", "d"].map((id) =>
      run.reader.read(page("text", id), 8, stop.signal),
    );
    await started.promise;
    expect(run.requests).toHaveLength(3);
    stop.abort();

    expect((await Promise.all(readings)).map((reading) => reading.failure)).toEqual(
      Array(4).fill("cancelled"),
    );
    expect(run.requests).toHaveLength(3);
    expect(run.requests.map((request) => request.signal?.aborted)).toEqual([true, true, true]);
    await run.reader.read(page("text", "a"), 8, stop.signal);
    expect(run.requests).toHaveLength(3);
  });

  it("reads nothing without an extractor", async () => {
    const reading = await new PageQuestionReader(undefined, "Why?").read(
      page("text"),
      8,
      running(),
    );

    expect(reading).toMatchObject({ partsRead: 0, failure: "no-reader" });
  });
});
