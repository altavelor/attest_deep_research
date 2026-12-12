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
      "<tr><td>2016<td>7.5<td><table><tr><td>a</td><td>b</td></tr></table> c" +
      "<tr><td> </td></tr></TABLE><p>Source:\n bank</p>";

    expect(read(html)).toBe(
      "Rates by year\nPercent\nYear|Rate|Note\n2015||<5 &lt; up\n2016|7.5|a b c\nSource: bank",
    );
  });

  it("keeps a table of 60 rows and 8 columns whole and cuts a larger one to that size", () => {
    expect(read(table(60, 8)).split("\n")).toEqual(lines(60, 8));
    expect(read(`${table(61, 9)}<p>after</p>`).split("\n")).toEqual([...lines(60, 8), "after"]);
  });

  it("reads comments and quoted attribute values as markup, not as rows, cells or tables", () => {
    const html =
      "<p>a<!-- <b> --> b</p><!--> c" +
      '<table><tr><td title="x > <table>">1</td><!-- <td>old</td> --><td data-end="</table>">2</td></tr>' +
      '<tr><td title="never closed>3</td><td><a href="/x">4</a></td></tr></table><!-- open <p>gone';

    expect(read(html)).toBe("a b c\n1|2\n3|4");
  });

  it("loses no text to unclosed or stray table markup and still converts the closed tables", () => {
    const closed = `<table>${row(["x", "y"])}</table>`;

    expect(read(`</table><table><tr><td>lost?</td></tr><p>tail</p>`)).toBe("lost? tail");
    expect(read(`<table><tr><td>layout${closed}<p>tail</p>`)).toBe("layout\nx|y\ntail");
    expect(read(`<table>${row(["a"])}</table tail`)).toBe("a </table tail");
    expect(read(`<table-row>${closed}</table-row>`)).toBe("x|y");
  });
});
