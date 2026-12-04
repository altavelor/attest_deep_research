import {
  PageFetchProvider,
  SearchProvider,
  WebPageFetchOptions,
  WebPageFetchResult,
} from "@application/ports";
import { pageFetchAbortFailure } from "@application/web";
import { withFetchDeadline } from "./fetchDeadline";
import { FetchHttpRuntime, fetchFailure, readTextResponse } from "./fetchHttp";

export class WaybackFetchProvider implements PageFetchProvider {
  readonly id = "wayback";

  constructor(
    private readonly pageFetcher: Pick<SearchProvider, "fetchPage">,
    private readonly runtime: FetchHttpRuntime = {},
  ) {}

  fetchPage(url: string, options: WebPageFetchOptions = {}): Promise<WebPageFetchResult> {
    return withFetchDeadline(options, this.runtime.timeoutMs, async (deadline) => {
      const { signal } = deadline;
      const response = await readTextResponse(
        { url: `https://archive.org/wayback/available?url=${encodeURIComponent(url)}` },
        this.runtime,
        signal,
        options.maxResponseBytes,
      );
      signal.throwIfAborted();
      if (!response.ok) return response;

      let snapshotUrl = "";
      try {
        const payload = JSON.parse(response.text) as {
          archived_snapshots?: { closest?: { available?: unknown; url?: unknown } };
        };
        const closest = payload.archived_snapshots?.closest;
        if (closest?.available === true && typeof closest.url === "string") {
          snapshotUrl = closest.url.replace(/^http:\/\//, "https://");
        }
      } catch {
        return fetchFailure(
          "web-fetch-bad-response",
          "Wayback returned an unexpected response.",
          false,
        );
      }
      if (!snapshotUrl) {
        return fetchFailure("web-fetch-no-snapshot", "No archived snapshot is available.", false);
      }

      if (!this.pageFetcher.fetchPage) {
        return fetchFailure(
          "web-fetch-unavailable",
          "No page-fetch provider is configured.",
          false,
        );
      }
      const timeoutMs = deadline.remainingMs();
      if (timeoutMs <= 0) return pageFetchAbortFailure(false);

      return this.pageFetcher.fetchPage(snapshotUrl, { ...options, timeoutMs, signal });
    });
  }
}
