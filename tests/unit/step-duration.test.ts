import { formatStepDuration } from "@apps/obsidian/ui/chat/workflow/stepDuration";

it("formats short and long step durations in the requested locale", () => {
  const durations = [850, 1234, 14_000, 65_000];

  expect(durations.map((ms) => formatStepDuration(ms, "en"))).toEqual([
    "0.9 s",
    "1.2 s",
    "14 s",
    "1 min 5 s",
  ]);
  expect(durations.map((ms) => formatStepDuration(ms, "ru"))).toEqual([
    "0,9 с",
    "1,2 с",
    "14 с",
    "1 мин 5 с",
  ]);
});
