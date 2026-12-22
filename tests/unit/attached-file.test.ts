import { describe, expect, it } from "vitest";

import {
  attachedDisplayPath,
  attachedDisplaySource,
  attachedFilePath,
  parseAttachedFilePath,
  safeAttachedName,
} from "@core/chat/attachedFile";

describe("attached file paths", () => {
  it("round-trips a stored file path and rejects anything that could stand for another path", () => {
    const ref = { id: "id-1_A", name: "Annual report.pdf" };
    const path = attachedFilePath(ref);

    expect(path).toBe("attest-file:id-1_A/Annual report.pdf");
    expect(parseAttachedFilePath(path)).toEqual(ref);
    expect(attachedDisplayPath(path)).toBe("Annual report.pdf");
    expect(attachedDisplayPath("Notes/a.md")).toBe("Notes/a.md");
    expect(
      attachedDisplaySource({ kind: "document", id: "s", path, title: "t", format: "docx" }),
    ).toMatchObject({ path: "Annual report.pdf" });
    for (const rejected of [
      "attest-file:id/dir/a.md",
      "attest-file:id/..\\a.md",
      "attest-file:id/a\u202egnp.md",
      `attest-file:id/${"a".repeat(121)}.md`,
      `attest-file:${"a".repeat(65)}/a.md`,
      "attest-file:../a.md",
      "attest-file:id",
      "attest-files:id/a.md",
      "Notes/a.md",
    ]) {
      expect(parseAttachedFilePath(rejected), rejected).toBeUndefined();
    }
  });

  it("bounds an untrusted name, keeps its extension and refuses one that would change it", () => {
    const long = safeAttachedName(`${"a".repeat(300)}.docx`)!;

    expect(long).toHaveLength(120);
    expect(long.endsWith(".docx")).toBe(true);
    expect(safeAttachedName(`${"a".repeat(115)}\u{1F600}.docx`)).toBe(`${"a".repeat(115)}.docx`);
    expect(safeAttachedName(" ../x\u0000y.md")).toBe(".._x_y.md");
    for (const refused of ["a.md\u0000", "a.md ", ".md", "..", "", `a.${"x".repeat(16)}`]) {
      expect(safeAttachedName(refused), refused).toBeUndefined();
    }
  });
});
