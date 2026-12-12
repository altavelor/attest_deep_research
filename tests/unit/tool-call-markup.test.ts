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

  it("leaves a substantial answer that only names or explains tags byte for byte", () => {
    const named = [
      "Wrap each call between <tool_call> and </tool_call> tags, then send it.",
      `Start with the <tool_call> marker.\n\n${PROSE}\n\n${PROSE}\n\nFinish with </tool_call>.`,
      "The tag is <tool_call>: it wraps a JSON object. Keep it short.",
      "Hermes models emit <tool_call>\nbefore the arguments.",
      "<tool_call> is the tag Hermes models use for calls.",
      "Use the <function_calls> **wrapper** element.",
      "The Ant script runs invoke name=deploy to start the server.",
      "- <tool_search_web> searches the web.\n1. <tool_fetch_web_page> reads a page.",
      "| <tool_search_web> | <tool_fetch_web_page> |",
      "The tools are: <tool_search_web>, <tool_fetch_web_page>. Both help.",
      "Wrap it between <tool_search_web> and </tool_search_web> tags.",
    ];

    for (const text of named) {
      const reply = `${PROSE}\n\n${text}`;
      expect(replyWithoutToolCalls(reply)).toBe(reply);
    }
  });

  it("treats a short reply whose tag has a call body or continues no sentence as markup", () => {
    const leaked = [
      "Let me look that up. <tool_search_web> weather in Paris today",
      "Sure, <tool_run_subagent> Find the current weather in Paris and report temperature and wind",
      "Checking. <tool_call> get the weather in Paris",
      "好的。<tool_run_subagent>查询巴黎今天的天气",
      "Let me search. <tool_search_web> query tides",
      '<｜DSML｜function_calls>\n<｜DSML｜invoke name="search_web">',
      'Let me search. <||DSML||invoke name="search_web">',
      'Let me search. <x:invoke name="search_web">',
      "Let me search. <xai:function_call> tides",
      'invoke name="search_web"\nquery: tides',
      "Let me search <tool_search_web>tides</tool_search_web>",
    ];

    for (const reply of leaked) expect(replyWithoutToolCalls(reply), reply).toBeNull();
  });

  it("splices the calls out of the reply itself, whatever characters it holds", () => {
    const kept = `${PROSE}\n\n\`\`\`\ncode\n\`\`\`\n\n\uE0000\uE001 ¤`;
    const repeated = 'Then <tool_call>call:list_notes(path="")<tool_call> done.';

    expect(replyWithoutToolCalls(`${kept}\n${CALL}`)).toBe(kept);
    expect(replyWithoutToolCalls(`${PROSE}\n${repeated}`)).toBe(`${PROSE}\nThen done.`);
  });

  it("stays linear on a call followed by repeated closing tags", () => {
    const closings = `<invoke></invoke> word${" </invoke>".repeat(14_000)}`;

    expect(cutToolCalls(closings, closings.length).cut).toBe(true);
  });

  it("stays linear on repeated mentions of a tag", () => {
    const named = "a <tool_call> b ".repeat(10_000);

    expect(cutToolCalls(named, named.length).cut).toBe(false);
  });
});
