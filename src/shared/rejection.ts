/**
 * Returns a rejection reason as an error object. An error, including one from another window, is
 * returned as it is, and any other reason becomes an error that keeps it as its cause.
 */
export function toError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  if (typeof reason === "object" && reason !== null && "name" in reason && "message" in reason) {
    return reason as Error;
  }
  return new Error(typeof reason === "string" ? reason : "The operation failed.", {
    cause: reason,
  });
}
