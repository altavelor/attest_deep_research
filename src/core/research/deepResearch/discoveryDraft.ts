import { closedTaskPart } from "./branchTask";
import { MAX_UNREAD_SOURCE_CHARS } from "./limits";

export const HYPOTHESIS_TEST_OPENING = "Test this hypothesis against the sources of this branch.";
export const UNREAD_SOURCES_OPENING =
  "These pages turned up in the branch's searches and were never opened.";

/** Tells whether an untrusted address can be listed inside a data frame of a prompt without closing it. */
export function isFrameSafeUrl(url: string): boolean {
  return (
    url.length <= MAX_UNREAD_SOURCE_CHARS &&
    /^https?:\/\/[^\s<>]+$/u.test(url) &&
    !/(?![\u007f-\u009f])\p{Cc}/u.test(url) &&
    closedTaskPart(url) === url
  );
}
