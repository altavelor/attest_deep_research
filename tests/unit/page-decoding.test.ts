import { decodePageText } from "@adapters/web/pageDecoding";

const cyrillic = "Привет";
const windows1251 = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];
const encoder = new TextEncoder();
const utf8 = encoder.encode(cyrillic);

describe("decodePageText", () => {
  it("decodes the declared charset from the header or a meta tag inside the scan limit", () => {
    const header = 'text/html; note="a; charset=utf-8"; CHARSET = "Windows-1251"';
    const meta = '<META data-charset="utf-8" charset=windows-1251>';
    const lastMeta = " ".repeat(4_096 - meta.length) + meta;
    const cases = [
      { name: "header", header, prefix: "", body: windows1251 },
      { name: "meta charset", header: null, prefix: meta, body: windows1251 },
      {
        name: "XHTML meta charset",
        header: "Application/XHTML+XML; note=example",
        prefix: "<script/>" + meta,
        body: windows1251,
      },
      {
        name: "plain text can quote an HTML meta element",
        header: "text/plain; note=example",
        prefix: meta,
        body: utf8,
      },
      {
        name: "plain text still uses a declared header charset",
        header: "text/plain; charset=windows-1251",
        prefix: "",
        body: windows1251,
      },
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
        body: utf8,
      },
      {
        name: "bare charset with trailing text falls back to UTF-8",
        header: "text/html; charset=windows-1251 invalid; note=example",
        prefix: meta,
        body: utf8,
      },
      {
        name: "quoted charset with trailing text falls back to UTF-8",
        header: 'text/html; charset="windows-1251" invalid',
        prefix: "",
        body: utf8,
      },
      {
        name: "nested charset in a malformed parameter is ignored",
        header: 'text/html; note="example; charset=windows-1251; tail"invalid',
        prefix: "",
        body: utf8,
      },
      {
        name: "a valid charset after a malformed parameter is recognized",
        header: 'text/html; note="example; charset=utf-8; tail"invalid; charset=windows-1251',
        prefix: "",
        body: windows1251,
      },
      {
        name: "unknown meta falls back to UTF-8",
        header: null,
        prefix: "<meta charset=unrecognized>",
        body: utf8,
      },
      {
        name: "only declarations count",
        header: null,
        prefix: `<!-- ${meta} --><meta content="text/html; charset=windows-1251">`,
        body: utf8,
      },
      {
        name: "raw and escapable raw content are skipped before a real meta tag",
        header: "text/html",
        prefix:
          '<script type="text/template"><meta charset=utf-8></SCRIPT>\n' +
          "<textarea></textarea-suffix><meta charset=utf-8></TEXTAREA>" +
          meta,
        body: windows1251,
      },
      {
        name: "unclosed raw content does not declare a charset",
        header: "text/html",
        prefix: "<style>" + meta,
        body: utf8,
      },
      {
        name: "plaintext consumes the remainder of the scan",
        header: "text/html",
        prefix: "<plaintext></plaintext>" + meta,
        body: utf8,
      },
      { name: "meta ends at scan limit", header: null, prefix: lastMeta, body: windows1251 },
      {
        name: "meta ends past scan limit",
        header: null,
        prefix: "é" + lastMeta.slice(1),
        body: utf8,
      },
    ];

    for (const { name, header, prefix, body } of cases) {
      const bytes = Uint8Array.from([...encoder.encode(prefix), ...body]);
      expect.soft(decodePageText(bytes, header, false).slice(prefix.length), name).toBe(cyrillic);
    }
  });

  it("uses and removes a UTF-8 or UTF-16 byte order mark before any declaration", () => {
    const cases = {
      "UTF-8": [0xef, 0xbb, 0xbf, ...utf8],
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
          decodePageText(Uint8Array.from(bytes), "text/plain; charset=windows-1251", false),
          name,
        )
        .toBe(cyrillic);
    }
  });
});
