import {
  BRANCH_CLAIMS_INSTRUCTION,
  MAX_CLAIMS_INSTRUCTION_CHARS,
  parseBranchClaims,
} from "@core/research/deepResearch";
import { redactSensitiveText } from "@shared";

const MOON = "The moon causes the ocean tides.";
const SUN = "The sun adds a smaller tidal force.";
const passages = new Map([
  ["source-1:revision-1", [MOON, "Columns a || b are compared here."]],
  ["source-2:revision-1", [SUN]],
]);
const moon = "[source-1:revision-1]";
const sun = "[source-2:revision-1]";
const tokens = (sources: number[]) => sources.map((index) => `source-${index}:revision-1`);
const claim = (text: string, quote: string | null, ...sources: number[]) => ({
  text,
  citationTokens: tokens(sources),
  quote,
  ...(quote === null ? {} : { quoteTokens: tokens(sources) }),
});
const block = (...lines: string[]) => `Findings.\n\nKEY CLAIMS\n${lines.join("\n")}`;

describe("claims of a finding", () => {
  it("reads the sourced lines after the last claims heading and keeps only quotes their sources hold", () => {
    const rows: [string, string, ReturnType<typeof claim>[]][] = [
      [
        "a correct quote, an invented one and a line without a source",
        block(
          `- Moon ${moon}. || "${MOON}"`,
          `- Sun ${sun} || "The sun is the only cause of tides."`,
          `- Wind raises tides || "${MOON}"`,
        ),
        [claim("Moon.", MOON, 1), claim("Sun", null, 2)],
      ],
      ["no heading", `- Moon ${moon} || "${MOON}"`, []],
      ["a translated heading", `Ключевые тезисы\n- Moon ${moon}`, []],
      [
        "only the block after the last heading, with indented and CRLF lines",
        `KEY CLAIMS\r\n- Old ${moon}\r\nKEY CLAIMS \r\n  - New ${moon}\r\n`,
        [claim("New", null, 1)],
      ],
      [
        "lines that are no bullet, state nothing or cite an unknown source",
        block(`Moon ${moon}`, `- ${moon} || "${MOON}"`, "- Moon [source-9:revision-1]"),
        [],
      ],
      [
        "several sources inside the statement, a repeated one counted once, the quote in one of them",
        block(`- ${moon} Moon ${sun}${moon} and sun || "${SUN}"`),
        [{ ...claim("Moon and sun", SUN, 1, 2), quoteTokens: tokens([2]) }],
      ],
      [
        "a quote of a source the claim does not cite",
        block(`- Moon ${moon} || "${SUN}" ${sun}`),
        [claim("Moon", null, 1)],
      ],
      [
        "separators in the statement and in the quote",
        block(`- a || b differ ${moon} || “Columns a || b are compared here.”.`),
        [claim("a || b differ", "Columns a || b are compared here.", 1)],
      ],
      ["a quote without quote marks", block(`- Moon ${moon} || ${MOON}`), [claim("Moon", MOON, 1)]],
    ];
    for (const [name, text, expected] of rows) {
      expect(parseBranchClaims(text, passages), name).toEqual(expected);
    }
  });

  it("cuts claims, text, sources and quotes to their bounds and bounds the instruction", () => {
    const many = new Map(
      Array.from({ length: 9 }, (_, index) => [`source-${index + 1}:revision-1`, [`${index}`]]),
    );
    const wave = `${"w".repeat(499)}\u{1f30a}`;
    many.set("source-9:revision-1", [MOON, wave]);
    const ninth = "[source-9:revision-1]";
    const sources = [...many.keys()].map((token) => `[${token}]`).join("");

    const nine = parseBranchClaims(
      block(...Array.from({ length: 9 }, (_, index) => `- Claim ${index} ${moon}`)),
      passages,
    );
    const [long, split, padded, halved] = parseBranchClaims(
      block(
        `- ${"x".repeat(301)} ${sources} || "${MOON}"`,
        `- ${"y".repeat(299)}\u{1f30a} ${moon}`,
        `- Padded ${ninth} || "${MOON.replace(" ", " ".repeat(600))}"`,
        `- Halved ${ninth} || "${wave}"`,
      ),
      many,
    );

    expect(nine.map((entry) => entry.text)).toEqual(
      Array.from({ length: 8 }, (_, index) => `Claim ${index}`),
    );
    expect(long!.text).toBe("x".repeat(300));
    expect(long!.citationTokens).toEqual([...many.keys()].slice(0, 8));
    expect(long!.quote).toBeNull();
    expect(split!.text).toBe("y".repeat(299));
    expect(padded!.quote).toBe(MOON);
    expect(halved!.quote).toBe("w".repeat(499));
    expect(BRANCH_CLAIMS_INSTRUCTION.length).toBeLessThanOrEqual(MAX_CLAIMS_INSTRUCTION_CHARS);
    expect(redactSensitiveText(BRANCH_CLAIMS_INSTRUCTION)).toBe(BRANCH_CLAIMS_INSTRUCTION);
    expect(redactSensitiveText(`"password": "abc"\n\n${BRANCH_CLAIMS_INSTRUCTION}`)).toContain(
      BRANCH_CLAIMS_INSTRUCTION,
    );
  });
});
