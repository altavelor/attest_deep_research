import { resolveResultSummary } from "@application/research";
import { buildSessionTraces } from "@application/use-cases/sub-agent/sessionTrace";
import { sanitizeSubAgentToolItem } from "@core/research/subAgent/observationCapture";
import {
  runSummary,
  toolRow,
  traceInputs,
  traceSession,
  workItem,
} from "../support/subAgentInspection";

describe("web fetch attribution", () => {
  it("summarizes compact, failed and focused fetches using only sizes, counts and safe attribution", () => {
    const fallback = {
      ok: true,
      totalChars: 2_048,
      origin: "search-provider",
      directFetchError: "web-fetch-http",
      head: "Private content",
    };
    const batch = JSON.stringify({ ok: true, pages: [fallback, { ok: false }] });
    expect(resolveResultSummary("fetch_web_page", batch)).toBe(
      "~2.0 kb (1 failed) · search-provider (web-fetch-http)",
    );
    const quoted = { ...fallback, extracts: [{ text: "Private quote" }] };
    const loaded = JSON.stringify({ ok: true, pages: [quoted, { ok: false }] });
    expect(resolveResultSummary("load_web_pages", loaded)).toBe(
      "~2.0 kb (1 failed) · search-provider (web-fetch-http)",
    );

    const section = JSON.stringify({
      ok: true,
      value: { ...fallback, sections: [{ text: "Secret passage" }] },
    });
    expect(resolveResultSummary("fetch_web_section", section)).toBe(
      "1 section · search-provider (web-fetch-http)",
    );

    const single = JSON.stringify({ ...fallback, directFetchError: "Private content" });
    expect(resolveResultSummary("fetch_url", single)).toBe("~2.0 kb · search-provider (unknown)");
  });

  it("carries the safe marker into the panel and trace with debug capture disabled", () => {
    const marker = "search-provider (web-fetch-http)";
    const item = workItem("fetch", "r1", 1, {
      name: "fetch_web_page",
      status: "complete",
      resultSummary: `~2.0 kb · ${marker}`,
      resultJson: JSON.stringify({ content: "Private content" }),
    });
    const { item: captured } = sanitizeSubAgentToolItem(item, {
      redact: (text) => text,
      debug: false,
      remainingRunChars: 2_000,
    });
    expect(captured.badge).toEqual({ text: marker });
    expect(captured).not.toHaveProperty("resultJson");

    const observation = [toolRow("r1", "fetch", 1, captured)];
    const session = traceSession("s1", [runSummary("r1", "s1")]);
    const [trace] = buildSessionTraces(traceInputs([session], observation), "parent-1");
    const step = trace?.runs[0]?.steps[0];
    expect(step).toMatchObject({ kind: "tool", status: "complete", message: marker });
    expect(JSON.stringify(step)).not.toContain("Private content");
  });
});
