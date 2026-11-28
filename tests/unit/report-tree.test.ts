import { describe, expect, it } from "vitest";

import { FOREIGN_NODE } from "../support/diagnosticReport";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { card, notRecorded, utilizationBar } from "@apps/obsidian/ui/diagnostics/view/primitives";
import {
  ElementNode,
  ReportChild,
  ReportTag,
  compact,
  el,
  text,
  withAttrs,
} from "@apps/obsidian/ui/diagnostics/view/tree";

describe("report tree emitters", () => {
  it("escapes markup characters in text and attribute values", () => {
    const node = withAttrs(el("div", 'a"b', text('<b>&"x"</b>')), { title: '"><script>' });

    expect(emitHtml([node])).toBe(
      '<div class="a&quot;b" title="&quot;&gt;&lt;script&gt;">&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;</div>',
    );
  });

  it("drops links that leave the page and attributes outside the whitelist", () => {
    const node = withAttrs(el("a", undefined, "go"), {
      href: "https://example.com/x",
      onclick: "alert(1)",
      "aria-label": "Sections",
    });
    const local = withAttrs(el("a", undefined, "go"), { href: "#dr-input", style: "width:1px" });
    const anchorTo = (href: string) => emitHtml([withAttrs(el("a", undefined, "go"), { href })]);

    expect(emitHtml([node])).toBe('<a aria-label="Sections">go</a>');
    expect(emitHtml([local])).toBe('<a href="#dr-input">go</a>');
    expect(anchorTo("#dr-run-2")).toBe('<a href="#dr-run-2">go</a>');
    for (const href of ["#", "#top", "#DR-input", "#dr-in put", "#dr-x?y", "#dr-"]) {
      expect(anchorTo(href), href).toBe("<a>go</a>");
    }
  });

  it("replaces an unknown tag with a span", () => {
    const hostile = { tag: "script", children: [text("alert(1)")] } as unknown as ElementNode;

    expect(emitHtml([hostile])).toBe("<span>alert(1)</span>");
    expect(emitHtml([el("strong" satisfies ReportTag, undefined, "ok")])).toBe(
      "<strong>ok</strong>",
    );
  });

  it("removes absent children and cards without content", () => {
    expect(compact([null, false, text("kept"), card("Empty", [])])).toEqual([text("kept")]);
    expect(emitHtml([el("div", undefined, null, false, "", "x")])).toBe("<div>x</div>");
  });

  it("drops a child that this module did not build instead of taking its tag, class or attributes", () => {
    const foreign = FOREIGN_NODE;
    const foreignText = { text: "forged" };
    const children = [foreign, foreignText, ["x"], true, {}] as unknown as ReportChild[];

    expect(emitHtml([el("div", undefined, ...children, "kept", 7)])).toBe("<div>kept7</div>");
    expect(compact([foreign as unknown as ElementNode, text("kept")])).toEqual([text("kept")]);
  });

  it("draws a meter width class rounded to the nearest five and clamped to 0-100", () => {
    const fillClass = (percent: number): string => {
      const html = emitHtml([utilizationBar(percent, "success")]);
      return /dr-fill (dr-fill-\d+)/.exec(html)?.[1] ?? "";
    };

    expect(fillClass(37)).toBe("dr-fill-35");
    expect(fillClass(38)).toBe("dr-fill-40");
    expect(fillClass(130)).toBe("dr-fill-100");
    expect(fillClass(-5)).toBe("dr-fill-0");
    expect(emitHtml([utilizationBar(37, "success")])).not.toContain("style");
  });

  it("names the missing data group in one muted line and escapes it", () => {
    expect(emitHtml([notRecorded("stage <times>")])).toBe(
      '<p class="dr-muted">Not recorded in this version: stage &lt;times&gt;</p>',
    );
  });
});
