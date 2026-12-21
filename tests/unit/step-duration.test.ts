import { formatStepDuration } from "@apps/obsidian/ui/chat/workflow/stepDuration";

it("formats short and long step durations in the requested locale", () => {
  const durations = [850, 1234, 9999, 10_000, 14_000, 59_999, 60_000, 65_000];

  expect(durations.map((ms) => formatStepDuration(ms, "en"))).toEqual([
    "0.9 s",
    "1.2 s",
    "10.0 s",
    "10 s",
    "14 s",
    "60 s",
    "1 min 0 s",
    "1 min 5 s",
  ]);
  expect(durations.map((ms) => formatStepDuration(ms, "ru"))).toEqual([
    "0,9 с",
    "1,2 с",
    "10,0 с",
    "10 с",
    "14 с",
    "60 с",
    "1 мин 0 с",
    "1 мин 5 с",
  ]);
});
