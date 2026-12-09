import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { MAX_PROMPT_LINES_SHOWN } from "@apps/obsidian/ui/diagnostics/view/chat/prompt";
import {
  sectionLabel,
  sectionNodes,
  spanNodes,
} from "@apps/obsidian/ui/diagnostics/view/chat/promptSections";

const HOSTILE_ID = "<img src=x onerror=alert(1)>";

const lines = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

describe("prompt section nodes", () => {
  it("titles an id from its words and draws each section as text only", () => {
    expect(sectionLabel("citation-policy")).toBe("Citation policy");
    expect(sectionLabel("date")).toBe("Date");

    const html = emitHtml(
      sectionNodes([
        { id: "same-one", state: "same", chars: 5, added: [] },
        { id: "fresh", state: "new", chars: 1_500, added: lines(250, "n") },
        { id: "grown", state: "changed", chars: 40, added: lines(250, "g") },
        { id: "shrunk", state: "changed", chars: 30, added: [] },
        { id: HOSTILE_ID, state: "removed", chars: 9, added: [] },
        { id: "same-two", state: "same", chars: 5, added: [] },
      ]),
    );

    expect(html).toContain(
      '<div class="dr-prompt-section"><strong>Fresh</strong><span class="dr-badge dr-badge-success">new</span><span class="dr-muted">1.5k characters</span></div>',
    );
    expect(html.match(/\+50 more lines/g)).toHaveLength(2);
    expect(html).toContain(lines(MAX_PROMPT_LINES_SHOWN, "n").join("\n"));
    expect(html).not.toContain(`n${MAX_PROMPT_LINES_SHOWN}`);
    expect(html).toContain('dr-badge-accent">changed</span>');
    expect(html).toMatch(
      /<strong>Shrunk<\/strong><span class="dr-badge dr-badge-accent">changed<\/span><span class="dr-muted">30 characters<\/span><span class="dr-muted">lines removed<\/span><\/div><p class="dr-muted">Removed: /,
    );
    expect(html).toContain("Removed: &lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain('<p class="dr-muted">Unchanged: Same one, Same two</p>');
    expect(html).not.toContain("<img");

    const spans = emitHtml(spanNodes([{ id: HOSTILE_ID, text: "<b>body</b>", chars: 11 }]));
    expect(spans).toBe(
      '<details><summary class="dr-lazy-title">&lt;img src=x onerror=alert(1)&gt;<span class="dr-muted">11 characters</span></summary><pre class="dr-prompt-text">&lt;b&gt;body&lt;/b&gt;</pre></details>',
    );
  });
});
