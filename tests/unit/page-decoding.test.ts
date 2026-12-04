import { decodePageText } from "@adapters/web/pageDecoding";

const cyrillic = "Привет";
const windows1251 = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];
const encoder = new TextEncoder();

describe("decodePageText", () => {
  it("decodes the declared charset from the header or a meta tag inside the scan limit", () => {
    const header = 'text/html; note="a; charset=utf-8"; CHARSET = "Windows-1251"';
    const meta = '<META data-charset="utf-8" charset=windows-1251>';
    const lastMeta = " ".repeat(4_096 - meta.length) + meta;
    const cases = [
      { name: "header", header, prefix: "", body: windows1251 },
      { name: "meta charset", header: null, prefix: meta, body: windows1251 },
      {
        name: "http-equiv",
        header: "text/html",
        prefix: `<meta content="text/html; charset='windows-1251'" HTTP-EQUIV=Content-Type>`,
        body: windows1251,
      },
      {
        name: "header takes precedence",
        header,
        prefix: "<meta charset=utf-8>",
        body: windows1251,
      },
      {
        name: "unknown header falls back to UTF-8",
        header: "text/html; charset=unrecognized",
        prefix: meta,
        body: encoder.encode(cyrillic),
      },
      {
        name: "unknown meta falls back to UTF-8",
        header: null,
        prefix: "<meta charset=unrecognized>",
        body: encoder.encode(cyrillic),
      },
      {
        name: "only declarations count",
        header: null,
        prefix: `<!-- ${meta} --><meta content="text/html; charset=windows-1251">`,
        body: encoder.encode(cyrillic),
      },
      { name: "meta ends at scan limit", header: null, prefix: lastMeta, body: windows1251 },
      {
        name: "meta ends past scan limit",
        header: null,
        prefix: "é" + lastMeta.slice(1),
        body: encoder.encode(cyrillic),
      },
    ];

    for (const { name, header, prefix, body } of cases) {
      const bytes = Uint8Array.from([...encoder.encode(prefix), ...body]);
      expect.soft(decodePageText(bytes, header, false).slice(prefix.length), name).toBe(cyrillic);
    }
  });

  it("uses and removes a UTF-8 or UTF-16 byte order mark before any declaration", () => {
    const cases = {
      "UTF-8": [0xef, 0xbb, 0xbf, ...encoder.encode(cyrillic)],
      "UTF-16LE": [
        0xff, 0xfe, 0x1f, 0x04, 0x40, 0x04, 0x38, 0x04, 0x32, 0x04, 0x35, 0x04, 0x42, 0x04,
      ],
      "UTF-16BE": [
        0xfe, 0xff, 0x04, 0x1f, 0x04, 0x40, 0x04, 0x38, 0x04, 0x32, 0x04, 0x35, 0x04, 0x42,
      ],
    };

    for (const [name, bytes] of Object.entries(cases)) {
      expect
        .soft(
          decodePageText(Uint8Array.from(bytes), "text/html; charset=windows-1251", false),
          name,
        )
        .toBe(cyrillic);
    }
  });
});
