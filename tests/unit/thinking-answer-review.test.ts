import { reviewDue } from "@application/use-cases/research/thinkingAnswerReview";

describe("reviewDue", () => {
  it("allows one review while tools are on and a fetch round and an answer round remain", () => {
    const open = { used: false, forceSynthesis: false, roundsLeft: 3 };
    const states = [
      open,
      { ...open, used: true },
      { ...open, forceSynthesis: true },
      { ...open, roundsLeft: 2 },
    ];

    expect(states.map(reviewDue)).toEqual([true, false, false, false]);
  });
});
