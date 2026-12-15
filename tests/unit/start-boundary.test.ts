import { characterBefore, matchesWithStart, replaceWithStart } from "@core/text";

describe("characterBefore", () => {
  it("reads the whole code point before an index and nothing at the start", () => {
    expect(characterBefore("ab", 0)).toBe("");
    expect(characterBefore("ab", 2)).toBe("b");
    expect(characterBefore("a😀b", 3)).toBe("😀");
    expect(characterBefore("\udc00b", 1)).toBe("\udc00");
  });
});

describe("matchesWithStart", () => {
  it("resumes after a refused start and finds a match that begins inside it", () => {
    const afterLetter = ({ index }: RegExpExecArray) =>
      /\p{L}/u.test(characterBefore("a12 5", index));
    const found = [...matchesWithStart("a12 5", /\d+/g, { accepts: (m) => !afterLetter(m) })];
    expect(found.map((match) => match[0])).toEqual(["2", "5"]);
  });

  it("skips the starts that follow a refused character instead of matching there", () => {
    const text = `a${"1".repeat(30_000)}`;
    const found = [...matchesWithStart(text, /\d+/g, { notAfter: /[\p{L}\p{Nd}]/u })];
    expect(found).toEqual([]);
  });

  it("steps over a surrogate pair when it refuses a start and keeps empty matches moving", () => {
    expect([...matchesWithStart("😀x", /\P{L}/gu, { accepts: () => false })]).toEqual([]);
    expect([...matchesWithStart("ab", /(?=b)|$/g, {})].map((match) => match.index)).toEqual([1, 2]);
  });
});

describe("replaceWithStart", () => {
  it("replaces only the accepted matches and keeps the text between them", () => {
    const replaced = replaceWithStart("1a a 2a", /a/g, { notAfter: /\d/u }, () => "X");
    expect(replaced).toBe("1a X 2a");
  });
});
