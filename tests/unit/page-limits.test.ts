import { listedWebResultsFor } from "@core/web";

describe("listedWebResultsFor", () => {
  it("enables listing above twenty hits and caps it at sixty", () => {
    const budgets = [30_000, 41_999, 42_000, 119_999, 120_000, 122_000];
    expect(budgets.map(listedWebResultsFor)).toEqual([undefined, undefined, 21, 59, 60, 60]);
  });
});
