import { roundStage } from "@core/research";

describe("roundStage", () => {
  it("reserves the last round for the answer and marks the round two tool rounds before it", () => {
    const cases: [round: number, maxRounds: number, stage: string][] = [
      [1, 1, "work"],
      [2, 2, "answer"],
      [11, 12, "work"],
      [12, 12, "answer"],
      [13, 12, "answer"],
      [9, 12, "work"],
      [10, 12, "wrap-up"],
      [1, 3, "work"],
      [2, 4, "wrap-up"],
    ];

    expect(cases.map(([round, maxRounds]) => roundStage(round, maxRounds))).toEqual(
      cases.map(([, , stage]) => stage),
    );
  });
});
