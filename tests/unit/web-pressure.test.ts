import { webPressureOf } from "@core/web";

describe("web pressure", () => {
  it("turns elevated at 30 requests and high at 60, and a spent budget alone is high", () => {
    const pressure = (requests: number, spent = false) => webPressureOf({ requests }, spent);

    expect([0, 29, 30, 59, 60].map((requests) => pressure(requests))).toEqual([
      "normal",
      "normal",
      "elevated",
      "elevated",
      "high",
    ]);
    expect(pressure(0, true)).toBe("high");
  });
});
