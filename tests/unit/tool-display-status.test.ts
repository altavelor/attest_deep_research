import { toolDisplayStatus } from "@core/conversation";

it("derives stopped only for pending tools in interrupted runs", () => {
  const cases = [
    ["pending", "streaming", "pending"],
    ["pending", "interrupted", "stopped"],
    ["pending", "complete", "pending"],
    ["failed", "interrupted", "failed"],
    ["complete", "interrupted", "complete"],
  ] as const;

  expect(cases.map(([status, phase]) => toolDisplayStatus({ status }, phase))).toEqual(
    cases.map(([, , expected]) => expected),
  );
});
