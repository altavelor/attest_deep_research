import { CHAT_SCHEMA_VERSION, parseSavedChat } from "@core/chat/savedChat";

it("keeps vault paths and well-formed stored-file paths of a saved chat and drops the others", () => {
  const stored = [
    "Notes/a.md",
    "Folder/",
    "attest-file:one/a.pdf",
    "attest-file:../a.pdf",
    "attest-file:one/dir/a.pdf",
    7,
  ];
  const chat = parseSavedChat({
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: "chat-1",
    title: "Tides",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [
      { role: "user", content: "Q", contextPaths: stored },
      { role: "user", content: "R", contextPaths: ["attest-file:x"] },
    ],
    lastAnswer: null,
    attachedContextPaths: stored,
    chatSettings: { chatModelProfileId: "profile", searchMode: "indexOnly" },
  })!;

  const kept = ["Notes/a.md", "Folder/", "attest-file:one/a.pdf"];
  expect(chat.attachedContextPaths).toEqual(kept);
  expect(chat.messages[0].contextPaths).toEqual(kept);
  expect(chat.messages[1]).not.toHaveProperty("contextPaths");
});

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

it("reads the diagnostic journal only from a current file and never keeps an unparsed one", () => {
  const journal = {
    entries: [
      {
        kind: "history.compacted",
        at: "2026-12-07T10:00:00.000Z",
        compactedCount: 2,
        automatic: true,
      },
    ],
    omitted: 0,
  };
  const journalOf = (schemaVersion: number, diagnosticJournal: unknown) => {
    const chat = parseSavedChat({
      schemaVersion,
      id: "chat-1",
      title: "Tides",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      messages: [],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: { chatModelProfileId: "profile", searchMode: "indexOnly" },
      diagnosticJournal,
    });
    return chat && "diagnosticJournal" in chat ? chat.diagnosticJournal : "absent";
  };

  expect(journalOf(CHAT_SCHEMA_VERSION, journal)).toEqual(journal);
  expect(journalOf(3, journal)).toBe("absent");
  expect(journalOf(CHAT_SCHEMA_VERSION, { entries: "damaged", omitted: 0 })).toBe("absent");
});
