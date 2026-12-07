import { CHAT_SCHEMA_VERSION, parseSavedChat } from "@core/chat/savedChat";

it("retains valid optional research depth settings and drops invalid fields independently", () => {
  const parseSettings = (researchDepth: unknown, researchDepthBinding: unknown) =>
    parseSavedChat({
      schemaVersion: CHAT_SCHEMA_VERSION,
      id: "chat-1",
      title: "Tides",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      messages: [],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: {
        chatModelProfileId: "profile",
        searchMode: "indexOnly",
        researchDepth,
        researchDepthBinding,
      },
    })?.chatSettings;
  const binding = { researchId: "research-1", preset: "conservative" };
  expect(parseSettings("thorough", binding)).toMatchObject({
    researchDepth: "thorough",
    researchDepthBinding: binding,
  });
  expect(parseSettings("unknown", binding)).not.toHaveProperty("researchDepth");
  for (const invalid of [
    [],
    null,
    {},
    { ...binding, researchId: "../other" },
    { ...binding, preset: "unknown" },
  ]) {
    expect(parseSettings("balanced", invalid)).toEqual({
      chatModelProfileId: "profile",
      searchMode: "indexOnly",
      researchDepth: "balanced",
    });
  }
});

it("keeps a known Thinking level through save and reopen and reads any other value as absent", () => {
  const reopenedLevel = (thinkingLevel: unknown) => {
    const saved = JSON.stringify({
      schemaVersion: CHAT_SCHEMA_VERSION,
      id: "chat-1",
      title: "Tides",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      messages: [],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: { chatModelProfileId: "profile", searchMode: "indexOnly", thinkingLevel },
    });
    const settings = parseSavedChat(JSON.parse(saved))?.chatSettings;
    return settings && "thinkingLevel" in settings ? settings.thinkingLevel : "absent";
  };
  const cases: [stored: unknown, reopened: unknown][] = [
    ["conservative", "conservative"],
    ["thorough", "thorough"],
    ["extreme", "absent"],
    [12, "absent"],
    [undefined, "absent"],
  ];

  expect(cases.map(([stored]) => reopenedLevel(stored))).toEqual(
    cases.map(([, reopened]) => reopened),
  );
});
