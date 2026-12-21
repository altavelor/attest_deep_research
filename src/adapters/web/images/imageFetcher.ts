import { HostRequestThrottle } from "../HostRequestThrottle";
import { WebPageFetcher } from "../WebPageFetcher";

export type ImageTransport = (
  url: string,
  init: RequestInit,
  timeoutMs: number,
) => Promise<Response>;

const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif";
const IMAGE_FETCH_CONCURRENCY = 4;
const IMAGE_FETCH_INTERVAL_MS = 250;
const IMAGE_FETCH_TIMEOUT_MS = 20_000;

/** Builds the page fetcher that image downloads share, with its own host throttle. */
export function createImageFetcher(transport: ImageTransport): WebPageFetcher {
  return new WebPageFetcher({
    requestPage: (url, timeoutMs, signal) =>
      transport(
        url,
        { method: "GET", headers: { accept: IMAGE_ACCEPT }, redirect: "manual", signal },
        timeoutMs,
      ),
    throttle: new HostRequestThrottle({
      maxConcurrent: IMAGE_FETCH_CONCURRENCY,
      perHostIntervalMs: IMAGE_FETCH_INTERVAL_MS,
    }),
    defaultTimeoutMs: IMAGE_FETCH_TIMEOUT_MS,
  });
}
