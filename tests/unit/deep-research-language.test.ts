import { createResearchLabelCatalogue } from "@adapters/i18n";
import {
  detectResearchLanguage,
  emptyBudgetState,
  label,
  stopReasonOf,
  parseClarification,
  researchLanguageOf,
  validateResearchSection,
  type ResearchState,
} from "@core/research/deepResearch";
import { pendingResearch } from "../support/deepResearch";

function stored(state: ResearchState) {
  return validateResearchSection(
    JSON.parse(JSON.stringify({ schema: 1, active: state, history: [] })),
  );
}

describe("deep research language", () => {
  it("detects the language of a question by script, then by Latin stop words, then English", () => {
    expect(detectResearchLanguage("Почему бывают приливы? (tides)")).toBe("ru");
    expect(detectResearchLanguage("Wie entstehen die Gezeiten?")).toBe("de");
    expect(detectResearchLanguage("Por que as marés do oceano mudam com a lua e o sol?")).toBe(
      "en",
    );
    expect(
      detectResearchLanguage("Come le maree del mare e la luna sono legate in una legge?"),
    ).toBe("en");
  });

  it("keeps the reported language of a clarification only when it is a language tag", () => {
    const reply = (language: unknown) =>
      parseClarification(JSON.stringify({ status: "ready", assumptions: [], language }));
    expect(reply(" RU ")).toMatchObject({ language: "ru" });
    expect(reply("Russian language")).toMatchObject({ language: null });
  });

  it("stores a valid research language, rejects a malformed one and derives a missing one", () => {
    const state = { ...pendingResearch(), question: "Почему бывают приливы?" };
    const kept = stored({ ...state, language: "zh-cn" });
    expect(kept.ok && kept.value.active?.language).toBe("zh-cn");
    expect(stored({ ...state, language: "not a tag" }).ok).toBe(false);
    const old = stored(state);
    expect(old.ok && old.value.active).not.toHaveProperty("language");
    expect(researchLanguageOf(old.ok ? old.value.active! : state)).toBe("ru");
  });

  it("names the exhausted budget dimension in the research language and a stored time closure as settled", () => {
    const ru = createResearchLabelCatalogue().labelsFor("ru");
    const cases = [
      [
        { reason: "exhausted", dimension: "modelRounds" },
        label(ru, "stopBudget", { dimension: ru.dimensionModelRounds }),
      ],
      [{ reason: "time", dimension: null }, ru.stopSettled],
    ] as const;
    for (const [closed, reason] of cases) {
      expect(stopReasonOf({ ...emptyBudgetState(), closed }, ru), closed.reason).toBe(reason);
    }
  });
});
