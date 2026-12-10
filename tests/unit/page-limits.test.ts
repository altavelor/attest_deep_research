import { searchCallCharsFor } from "@core/web";

describe("searchCallCharsFor", () => {
  it("takes a quarter of the result budget between 4 000 and 20 000 characters", () => {
    const bounds = [undefined, 0, 15_999, 16_004, 30_000, 79_999, 80_004, 200_000].map(
      searchCallCharsFor,
    );

    expect(bounds).toEqual([20_000, 4_000, 4_000, 4_001, 7_500, 19_999, 20_000, 20_000]);
  });
});
