// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { FOREIGN_NODE } from "../support/diagnosticReport";
import { createContainer, installObsidianDomHelpers } from "../support/domHarness";
import { stripAnchors } from "@apps/obsidian/ui/diagnostics/view/chat/turn";
import { emitDom } from "@apps/obsidian/ui/diagnostics/view/emitDom";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import {
  card,
  dl,
  lazyDetails,
  notRecorded,
  panel,
  sub,
  utilizationBar,
} from "@apps/obsidian/ui/diagnostics/view/primitives";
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

  it("wraps each sub heading and what follows it in a panel, keeping earlier nodes and ready panels apart", () => {
    const body = (cls: string) => el("p", cls);
    const node = card("T", [
      body("before"),
      sub("One"),
      body("a"),
      sub("Two"),
      body("b"),
      panel("Own", [body("c")], "q"),
      body("tail"),
    ]);

    expect(emitHtml(compact([node]))).toContain(
      '<div class="dr-card-body"><p class="before"></p><div class="dr-panel"><h4 class="dr-sub">One</h4><p class="a"></p></div>' +
        '<div class="dr-panel"><h4 class="dr-sub">Two</h4><p class="b"></p></div>' +
        '<div class="dr-panel"><h4 class="dr-sub">Own<span class="dr-panel-suffix">q</span></h4><p class="c"></p></div><p class="tail"></p></div>',
    );
  });

  it("lets a fact with a value longer than forty characters take a whole row", () => {
    const html = emitHtml([
      dl([
        ["Short", "x".repeat(40)],
        ["Long", el("span", undefined, "y".repeat(41))],
      ]),
    ]);

    expect(html).toContain("<div><dt>Short</dt>");
    expect(html).toContain('<div class="dr-fact-wide"><dt>Long</dt>');
  });

  it("builds a lazy body when the reader first opens it and never again, at once for HTML or an open disclosure, and keeps it when anchors are stripped", () => {
    installObsidianDomHelpers();
    const link = withAttrs(el("a", "l", "go"), { href: "#dr-input" });
    const build = vi.fn(() => [el("p", undefined, "body")]);
    const closed = lazyDetails(["head"], build);
    const container = createContainer();

    emitDom(container, [closed]);
    const details = container.querySelector("details") as HTMLDetailsElement;
    expect(build).not.toHaveBeenCalled();
    expect(details.textContent).toBe("head");
    details.dispatchEvent(new Event("toggle"));
    expect(build).not.toHaveBeenCalled();
    for (const open of [true, false, true]) {
      details.open = open;
      details.dispatchEvent(new Event("toggle"));
    }

    expect(build).toHaveBeenCalledTimes(1);
    expect(details.querySelectorAll("p")).toHaveLength(1);
    expect(emitHtml([closed])).toBe(
      '<details><summary class="dr-lazy-title">head</summary><p>body</p></details>',
    );
    expect(build).toHaveBeenCalledTimes(2);
    const opened = createContainer();
    emitDom(opened, [lazyDetails(["head"], build, { open: true })]);
    expect(build).toHaveBeenCalledTimes(3);
    expect(opened.querySelector("details[open] p")?.textContent).toBe("body");
    const stripped = stripAnchors([
      withAttrs(
        lazyDetails(["head"], () => [link]),
        { id: "dr-x", "aria-controls": "dr-y" },
      ),
    ]);
    expect(emitHtml(stripped)).toBe(
      '<details><summary class="dr-lazy-title">head</summary><span class="l">go</span></details>',
    );
  });
});
