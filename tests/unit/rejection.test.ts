import { toError } from "@shared";

describe("toError", () => {
  it("keeps an error and an error from another window, and wraps any other reason", () => {
    const error = new Error("failed");
    const foreign = { name: "AbortError", message: "aborted" };

    expect(toError(error)).toBe(error);
    expect(toError(foreign)).toBe(foreign);
    expect(toError("stopped")).toMatchObject({ message: "stopped", cause: "stopped" });
    expect(toError(undefined)).toMatchObject({ message: "The operation failed." });
  });
});
