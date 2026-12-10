import { readToolFailureFields, toolFailureFields } from "@core/agent";

describe("tool failure fields", () => {
  it("keeps a safe code, a 100-599 status and a short media type, and drops everything else", () => {
    expect(
      toolFailureFields("web-fetch-http", {
        status: 599,
        contentType: "application/vnd.api+json",
        message: "secret",
      }),
    ).toEqual({
      errorCode: "web-fetch-http",
      errorStatus: 599,
      errorContentType: "application/vnd.api+json",
    });
    expect(toolFailureFields("<script>", { status: 99, contentType: "text/html; x=y" })).toEqual({
      errorCode: "unknown",
    });
    expect(toolFailureFields("a".repeat(200), { status: 600 })).toEqual({ errorCode: "unknown" });
    expect(toolFailureFields("a".repeat(64), { status: 100 })).toEqual({
      errorCode: "a".repeat(64),
      errorStatus: 100,
    });
    expect(toolFailureFields(undefined, { status: 200.5 })).toEqual({ errorCode: "unknown" });
    const longType = `text/${"a".repeat(76)}`;
    expect(toolFailureFields("x", { contentType: longType })).toEqual({ errorCode: "x" });
    expect(toolFailureFields("x", { contentType: longType.slice(0, 80) })).toMatchObject({
      errorContentType: longType.slice(0, 80),
    });
  });

  it("reads nothing from a report stored without the fields and re-checks the stored ones", () => {
    expect(readToolFailureFields({})).toEqual({});
    expect(
      readToolFailureFields({ errorCode: "<b>", errorStatus: "503", errorContentType: "a/b" }),
    ).toEqual({ errorCode: "unknown", errorContentType: "a/b" });
  });
});
