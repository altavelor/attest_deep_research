// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";

import { createMetricCounter } from "@apps/obsidian/ui/chat/metricCounter";

describe("metric counter", () => {
  it("eases toward the target, never decreases, and writes only when the rounded value changes", () => {
    const text = document.createTextNode("");
    const format = vi.fn((value: number) => String(value));
    const counter = createMetricCounter(text, format);
    counter.setTarget(36200);

    const values: number[] = [];
    for (let frame = 0; frame < 600 && !counter.settled(); frame++) {
      counter.step(16);
      values.push(Number(text.data));
    }

    expect(counter.settled()).toBe(true);
    expect(text.data).toBe("36200");
    expect(values).toEqual([...values].sort((a, b) => a - b));
    const writtenValues = format.mock.calls.map(([value]) => value);
    expect(writtenValues).toEqual([...new Set(writtenValues)]);
    expect(writtenValues.at(-1)).toBe(36200);

    counter.setTarget(Number.NaN);
    expect(counter.settled()).toBe(true);

    counter.snap(0);
    expect(text.data).toBe("0");
    expect(counter.settled()).toBe(true);
    counter.snap(Number.NaN);
    expect(text.data).toBe("0");
  });

  it("writes the target at once for an instant counter", () => {
    const text = document.createTextNode("");
    const counter = createMetricCounter(text, (value) => String(value), { instant: true });
    counter.setTarget(5000);

    expect(text.data).toBe("5000");
    expect(counter.settled()).toBe(true);
    expect(counter.step(16)).toBe(false);
  });
});
