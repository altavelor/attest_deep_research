import type { WebPageFetchFailure, WebPageFetchSafety } from "@application/ports";

export function pageFetchSafety(failure: WebPageFetchFailure): WebPageFetchSafety | undefined {
  const { code, details } = failure.error;
  switch (code) {
    case "unsafe-web-url":
    case "web-fetch-resource-restricted":
    case "web-fetch-cancelled":
      return code;
    case "web-fetch-redirect":
      if (typeof details?.reason === "string") return "unsafe-web-url";
  }
  return failure.safety;
}

export function pageFetchAbortFailure(callerAborted: boolean): WebPageFetchFailure {
  return {
    ok: false,
    error: callerAborted
      ? { code: "web-fetch-cancelled", message: "Page fetch was cancelled.", retryable: false }
      : { code: "web-fetch-timeout", message: "Page fetch timed out.", retryable: true },
  };
}

export function pageFetchRejection(error: unknown): WebPageFetchFailure {
  if (error instanceof Error && error.name === "AbortError") {
    return pageFetchAbortFailure(false);
  }
  return {
    ok: false,
    error: { code: "web-fetch-network", message: "Page fetch failed.", retryable: true },
  };
}
