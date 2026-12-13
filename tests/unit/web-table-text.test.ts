import { extractReadableText } from "@adapters/web";

const row = (cells: string[]) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
const table = (rows: number, columns: number) =>
  `<table>${Array.from({ length: rows }, (_, at) =>
    row(Array.from({ length: columns }, (_, column) => `${at}.${column}`)),
  ).join("")}</table>`;
const lines = (rows: number, columns: number) =>
  Array.from({ length: rows }, (_, at) =>
    Array.from({ length: columns }, (_, column) => `${at}.${column}`).join("|"),
  );
const read = (html: string) => extractReadableText(html, 100_000);

describe("readable text of page tables", () => {
  it("puts every row on its own line with cells separated and leaves the prose collapsed", () => {
    const html =
      "<p>Rates\n by   year</p><TABLE class=a><caption>Percent</caption><thead>" +
      "<tr><th>Year</th><th>Rate</th><th>Note</th></tr></thead>" +
      "<tr>\n <td>2015</td> <td></td> <td><5 &amp;lt; <b>up</b></td>\n </tr>" +
      "<tr><td>2016<td>7|5<td><table><tr><td>a</td><td>b</td></tr></table> c" +
      "<tr><td> </td></tr></TABLE><p>Source:\n bank</p>";

    expect(read(html)).toBe(
      "Rates by year\nPercent\nYear|Rate|Note\n2015||<5 &lt; up\n2016|7¦5|a b c\nSource: bank",
    );
  });

  it("keeps values under their headers when cells span rows and columns", () => {
    const html =
      "<table><tr><th>Country</th><th>Year</th><th>Rate</th></tr>" +
      '<tr><td rowspan="2">France</td><td>2024</td><td>7</td></tr>' +
      "<tr><td>2025</td><td>9</td></tr>" +
      "<tr><td colspan=2>Total</td><td>16</td></tr>" +
      '<tr><td title="see rowspan=2 colspan=3">Peru</td><td>2023</td><td>1</td></tr>' +
      "<tr><td>Spain</td><td>2024</td><td rowspan=2>5</td></tr><tr><td>Italy</td><td>2025</td></tr></table>";

    expect(read(html).split("\n")).toEqual([
      "Country|Year|Rate",
      "France|2024|7",
      "France|2025|9",
      "Total||16",
      "Peru|2023|1",
      "Spain|2024|5",
      "Italy|2025|5",
    ]);
  });

  it("keeps a table of 60 rows and 8 columns whole and cuts a larger one to that size", () => {
    expect(read(table(60, 8)).split("\n")).toEqual(lines(60, 8));
    const cut = read(`${table(61, 9)}<p>after</p>`).split("\n");
    expect(cut.slice(0, 60)).toEqual(lines(60, 8));
    expect(cut.slice(60)).toEqual([expect.stringMatching(/\b1\b/), "after"]);
  });

  it("keeps a layout table larger than the limits whole and converts the data table inside it", () => {
    const long = "x".repeat(301);
    const cells = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    const layout =
      `<table>${row(["menu", long])}${row(cells).repeat(70)}` +
      `<tr><td>${table(2, 2)}</td><td>END</td></tr></table>`;

    expect(read(layout).split("\n")).toEqual([
      `menu ${long}${` ${cells.join(" ")}`.repeat(70)}`,
      ...lines(2, 2),
      "END",
    ]);
  });

  it("takes as data only a table of two full rows with short cells and no page structure", () => {
    const full = row(["a", "b"]);
    const withRow = (cell: string) => read(`<table>${full}${row(["c", cell])}</table>`);
    const nested = (cell: string) => `<table>${row([cell])}</table>`;
    const widest = "x".repeat(300);
    const [head, tail] = ["x".repeat(200), "y".repeat(100)];

    expect(read(`<table>${full}${row(["c"])}</table>`)).toBe("a b c");
    expect(withRow(widest)).toBe(`a|b\nc|${widest}`);
    expect(withRow(`${widest}y`)).toBe(`a b c ${widest}y`);
    expect(withRow(`${head}${nested(tail)}`)).toBe(`a b c ${head} ${tail}`);
    expect(withRow(nested("<ul><li>d</li></ul>"))).toBe("a b c d");
    expect(withRow(nested("<h2>d</h2>"))).toBe("a b c d");
    expect(read(`<table>${row(["", "a"]).repeat(2)}</table>`)).toBe("a a");
    expect(withRow(nested(`<table>${full}${full}</table>`))).toBe("a b c\na|b\na|b");
  });

  it("reads comments and quoted attribute values as markup, not as rows, cells or tables", () => {
    const html =
      "<p>a<!-- <b> --> b</p><!--> c" +
      '<table><tr><td title="x > <table>">1</td><!-- <td>old</td> --><td data-end="</table>">2</td></tr>' +
      '<tr><td title="never closed>3</td><td><a href="/x">4</a></td></tr></table><!-- open <p>gone';

    expect(read(html)).toBe("a b c\n1|2\n3|4");
    expect(read("<p>a</p><!-- x --!><p>b</p>")).toBe("a b");
  });

  it("loses no text to unclosed or stray table markup and still converts the closed tables", () => {
    const rows = row(["x", "y"]).repeat(2);
    const closed = `<table>${rows}</table>`;

    expect(read(`</table><table><tr><td>lost?</td></tr><p>tail</p>`)).toBe("lost? tail");
    expect(read(`<table><tr><td>layout${closed}<p>tail</p>`)).toBe("layout\nx|y\nx|y\ntail");
    expect(read(`<table>${rows}</table tail`)).toBe("x y x y </table tail");
    expect(read(`<table-row>${closed}</table-row>`)).toBe("x|y\nx|y");
  });
});
