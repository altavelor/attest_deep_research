import { groundingOf } from "@core/research/deepResearch/reportGrounding";
import { describe, expect, it } from "vitest";

describe("report timeline dates", () => {
  it("keeps a date no more precise than the material states it with its year", () => {
    const material = groundingOf([
      "Opened in 2024. Закон принят 12 декабря 2025 года, запуск — в марте.",
      "Trials began on June 5, 2026 and ended 2026-07; the plan may 2027 change. Рейс 01.02.2028.",
    ]);
    const cases = {
      "2024-12-31": "2024",
      "2025-12-12": "2025-12-12",
      "2025-12-13": "2025-12",
      "2026-12-01": "2026",
      "2027-03-01": "2027",
      "2026-06-05": "2026-06-05",
      "2026-07-09": "2026-07",
      "2028-02-01": "2028-02-01",
      "2029-09-09": "2029",
    };

    for (const [written, shown] of Object.entries(cases)) {
      expect.soft(material.date(written), written).toBe(shown);
    }
  });
});
