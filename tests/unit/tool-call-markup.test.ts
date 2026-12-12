import {
  cutToolCalls,
  replyWithoutToolCalls,
  SUBSTANTIAL_PROSE_CHARS,
} from "@application/use-cases/research/sub-agent/leakedToolCallMarkup";

const PROSE =
  "The measured tide rose by two metres over the period. ".repeat(3) +
  "The second station reported the same trend with a smaller amplitude.";
const CALL = [
  "<function_calls>",
  '<invoke name="search_web">',
  '<parameter name="query">tides</parameter>',
  "</invoke>",
  "</function_calls>",
].join("\n");

describe("replyWithoutToolCalls", () => {
  it("answers nothing only when markup leaves less than a substantial stretch of prose", () => {
    const short = "x".repeat(SUBSTANTIAL_PROSE_CHARS - 1);
    const enough = "x".repeat(SUBSTANTIAL_PROSE_CHARS);

    expect(replyWithoutToolCalls(`${short}\n${CALL}`)).toBeNull();
    expect(replyWithoutToolCalls(`${enough}\n${CALL}`)).toBe(enough);
    expect(replyWithoutToolCalls("Let me search. <tool_call> call:find()")).toBeNull();
    expect(replyWithoutToolCalls("Use the <tool_call> tag.")).toBe("Use the <tool_call> tag.");
  });

  it("cuts call blocks out of a substantial answer and keeps its prose and named tags", () => {
    const call = '{"name": "search_index", "arguments": {"query": "x"}}';
    const named = "Name the <tool_search_index> tag and the invoke name= attribute in the text.";
    const tail = "More text. ".repeat(500);
    const cases: [string, string][] = [
      [`${PROSE}\n\n${CALL}\n\nDone.`, `${PROSE}\n\nDone.`],
      [`${PROSE}\n${call}\nDone.`, `${PROSE}\n\nDone.`],
      [`${PROSE}\n<tool_call|>\n\n${named}`, `${PROSE}\n<tool_call|>\n\n${named}`],
      [
        `${PROSE} 使用 <tool_search_index>标签。${PROSE}`,
        `${PROSE} 使用 <tool_search_index>标签。${PROSE}`,
      ],
      [`${PROSE}\n<invoke name="a">\nq\n\n${named}`, `${PROSE}\n\n${named}`],
      [`${PROSE}\n<invoke name="a">\nq\n\n</function_calls>\nDone.`, `${PROSE}\n\nDone.`],
      [`${PROSE}\n${CALL}\n${tail}`, `${PROSE}\n\n${tail}`],
    ];

    for (const [reply, expected] of cases) expect(replyWithoutToolCalls(reply)).toBe(expected);
  });

  it("leaves markup quoted in closed code beside prose, also inside quotes and list items", () => {
    const quoted = [
      `Use \`<tool_call>\` like this:\n\n\`\`\`xml\n${CALL}\n\`\`\``,
      "An example:\n> ~~~\n> <tool_search_web>q</tool_search_web>\n> ~~~",
      "> [!note]- Format\n> ```\n> <function_calls></function_calls>\n> ```",
      '- A step:\n\n  ~~~xml\n  <invoke name="a"></invoke>\n  ~~~\n- Another step.',
      "Indented:\n\n    <function_calls></function_calls>",
    ];

    for (const reply of quoted) expect(replyWithoutToolCalls(reply)).toBe(reply);
  });

  it("reads through code that hides the whole reply and past a fence that never closes", () => {
    const leaked = [
      `\`\`\`xml\n${CALL}\n\`\`\``,
      '```json\n{"name": "search_index", "arguments": {}}\n```',
      "`<function_calls></function_calls>`",
      `Let me search.\n\`\`\`\n${CALL}`,
      "Let me search.\n```\n<tool_search_web>q</tool_search_web>",
      `\`\`\`ls\`\`\` then\n${CALL}`,
      '```tool_code\nread_note(path="a.md")\n```',
    ];

    for (const reply of leaked) expect(replyWithoutToolCalls(reply), reply).toBeNull();
    const data = '```json\n{"name": "Kansas"}\n```';
    expect(replyWithoutToolCalls(data)).toBe(data);
  });

  it("stays linear on replies built from repeated tags", () => {
    const closings = `<invoke></invoke> word${" </invoke>".repeat(20_000)}`;
    const named = "a <tool_call> b ".repeat(10_000);

    expect(cutToolCalls(closings, closings.length).cut).toBe(true);
    expect(cutToolCalls(named, named.length).cut).toBe(false);
  });
});
