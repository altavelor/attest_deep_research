import { extractReadableText } from "@adapters/web";
import { tableText } from "@adapters/web/tableText";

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
const render = (html: string) => tableText(html, 100_000).split("\n");

describe("readable text of page tables", () => {
  it("puts every row on its own line with cells separated and separates it from paragraphs", () => {
    const html =
      "<p>Rates\n by   year</p><TABLE class=a><caption>Percent</caption><thead>" +
      "<tr><th>Year</th><th>Rate</th><th>Note</th></tr></thead>" +
      "<tr>\n <td>2015</td> <td></td> <td><5 &amp;lt; <b>up</b></td>\n </tr>" +
      "<tr><td>2016<td>7|5<td><table><tr><td>a</td><td>b</td></tr></table> c" +
      "<tr><td> </td></tr></TABLE><p>Source:\n bank</p>";

    expect(read(html)).toBe(
      "Rates by year\n\nPercent\nYear|Rate|Note\n2015||<5 &lt; up\n2016|7¦5|a b c\n\nSource: bank",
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

  it("keeps a table of 500 rows whole, and one of 24 columns", () => {
    expect(render(table(500, 2))).toEqual(lines(500, 2));
    expect(read(table(2, 24)).split("\n")).toEqual(lines(2, 24));
  });

  it("reports the rows beyond 500 and the columns beyond 24", () => {
    expect(render(table(501, 2))).toEqual([...lines(500, 2), "(1 more rows omitted)"]);
    expect(read(table(2, 27)).split("\n")).toEqual([...lines(2, 24), "(3 more columns omitted)"]);
  });

  it("counts the omitted rows of a table that is also too wide", () => {
    const wide = row(Array.from({ length: 25 }, (_, column) => `c${column}`));
    const cut = read(`<table>${wide}${row(["a", "b"]).repeat(501)}</table>`).split("\n");
    expect(cut.slice(-2)).toEqual(["(1 more columns omitted)", "(2 more rows omitted)"]);
  });

  it("stops adding rows once spanning cells have spent the table text budget of the page", () => {
    const spanning = `<tr>${`<td rowspan=500>${"x".repeat(299)}</td>`.repeat(20)}</tr>`;
    const html = `<table>${spanning}${"<tr><td>1</td><td>2</td></tr>".repeat(120)}</table>`;
    const text = extractReadableText(html.repeat(2), 4_000_000);
    expect(text.length).toBeLessThan(410_000);
    expect(text).toMatch(/\(\d+ more rows omitted\)$/);
  });

  it("recognises a data table before alt text lengthens its cells", () => {
    const image = `<img alt="${"long description ".repeat(17)}">`;
    const html = `<table>${row([`${image}Notebook with a long product name`, "999"])}${row(["Phone", "599"])}</table>`;
    expect(read(html)).toMatch(/Notebook with a long product name\|999\nPhone\|599$/);
  });

  it("keeps a layout table larger than the limits whole and converts the data table inside it", () => {
    const long = "x".repeat(301);
    const cells = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    const layout =
      `<table>${row(["menu", long])}${row(cells).repeat(70)}` +
      `<tr><td>${table(2, 2)}</td><td>END</td></tr></table>`;

    expect(read(layout).split("\n")).toEqual([
      `menu ${long}`,
      ...Array<string>(70).fill(cells.join(" ")),
      "",
      ...lines(2, 2),
      "",
      "END",
    ]);
  });

  it("takes as data only a table of two full rows with short cells and no page structure", () => {
    const full = row(["a", "b"]);
    const withRow = (cell: string) => read(`<table>${full}${row(["c", cell])}</table>`);
    const nested = (cell: string) => `<table>${row([cell])}</table>`;
    const widest = "x".repeat(300);
    const [head, tail] = ["x".repeat(200), "y".repeat(100)];

    expect(read(`<table>${full}${row(["c"])}</table>`)).toBe("a b\nc");
    expect(withRow(widest)).toBe(`a|b\nc|${widest}`);
    expect(withRow(`${widest}y`)).toBe(`a b\nc ${widest}y`);
    expect(withRow(`${head}${nested(tail)}`)).toBe(`a b\nc ${head}\n\n${tail}`);
    expect(withRow(nested("<ul><li>d</li></ul>"))).toBe("a b\nc\n\nd");
    expect(withRow(nested("<h2>d</h2>"))).toBe("a b\nc\n\n## d");
    expect(read(`<table>${row(["", "a"]).repeat(2)}</table>`)).toBe("a\na");
    expect(withRow(nested(`<table>${full}${full}</table>`))).toBe("a b\nc\n\na|b\na|b");
  });

  it("reads comments and quoted attribute values as markup, not as rows, cells or tables", () => {
    const html =
      "<p>a<!-- <b> --> b</p><!--> c" +
      '<table><tr><td title="x > <table>">1</td><!-- <td>old</td> --><td data-end="</table>">2</td></tr>' +
      '<tr><td title="never closed>3</td><td><a href="/x">4</a></td></tr></table><!-- open <p>gone';

    expect(read(html)).toBe("a b\n\nc\n\n1|2\n3|4");
    expect(read("<p>a</p><!-- x --!><p>b</p>")).toBe("a\n\nb");
  });

  it("loses no text to unclosed or stray table markup and still converts the closed tables", () => {
    const rows = row(["x", "y"]).repeat(2);
    const closed = `<table>${rows}</table>`;

    expect(read(`</table><table><tr><td>lost?</td></tr><p>tail</p>`)).toBe("lost?\n\ntail");
    expect(read(`<table><tr><td>layout${closed}<p>tail</p>`)).toBe("layout\n\nx|y\nx|y\n\ntail");
    expect(read(`<table>${rows}</table tail`)).toBe("x y\nx y\n</table tail");
    expect(read(`<table-row>${closed}</table-row>`)).toBe("x|y\nx|y");
  });
});
