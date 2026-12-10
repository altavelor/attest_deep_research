import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import type { ChatRunRequest } from "@application/use-cases/chat";
import { createEmptyContextDiagnostics } from "@application/use-cases/research/strategies/ResearchDiagnostics";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { buildChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/build";
import { eventually } from "../support/async";
import { createTestSessionManager, gatedResearch } from "../support/chatSessions";
import { MemoryFileSystem } from "../support/memoryFileSystem";

const SETTINGS: SavedChatSettings = {
  chatModelProfileId: "model-id",
  searchMode: "indexOnly",
  contextMode: "include",
  researchMode: "thinking",
  thinkingLevel: "balanced",
};

function request(question: string): ChatRunRequest {
  return {
    question,
    chatHistory: [],
    appendQuestion: true,
    contextPaths: [],
    includeActiveFile: false,
    includeContextDiagnostics: true,
    modelLabel: "Model Label",
    thinking: true,
  };
}

function at(second: number): void {
  vi.setSystemTime(new Date(Date.UTC(2026, 2, 1, 10, 0, second)));
}

describe("chat diagnostic report over a saved and reloaded chat", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  it("keeps the baseline, the settings of each run and every setting change across save and reload", async () => {
    const repository = new FileChatRepository({
      fileSystem: new MemoryFileSystem(),
      folder: "chats",
    });
    const gated = gatedResearch();
    const { manager } = createTestSessionManager({
      repository,
      createResearchService: gated.service,
      persistDiagnostics: true,
      now: () => new Date(),
    });
    const session = manager.createSession(SETTINGS);
    const finish = async (index: number): Promise<void> => {
      const diagnostics = createEmptyContextDiagnostics("include", "thinking");
      gated.emit(index, { type: "context", diagnostics });
      gated.emit(index, {
        type: "complete",
        answer: {
          question: "Q",
          answer: "A",
          citations: [],
          followUpQuestions: [],
          createdAt: new Date().toISOString(),
          contextDiagnostics: diagnostics,
        },
      });
      gated.end(index);
      await eventually(() => expect(session.status).toBe("completed"));
    };

    at(0);
    await manager.start(session.sessionId, request("First?"));
    await finish(0);
    at(10);
    manager.update(session.sessionId, { chatSettings: { ...SETTINGS, thinkingLevel: "thorough" } });
    at(20);
    await manager.start(session.sessionId, request("Second?"));
    at(30);
    manager.update(session.sessionId, {
      chatSettings: { ...SETTINGS, thinkingLevel: "conservative" },
    });
    await finish(1);

    const saved = await repository.loadChat(session.chatId!);
    const reopened = createTestSessionManager({ repository }).manager.adoptChat(saved!, SETTINGS);
    const report = buildChatDiagnosticReport({
      title: saved!.title,
      messages: reopened.messages,
      journal: reopened.diagnosticJournal,
      running: false,
    });
    const turns = report.stream.filter((item) => item.kind === "turn");
    expect(report.stream.map((item) => item.kind)).toEqual([
      "baseline",
      "turn",
      "settings",
      "turn",
    ]);
    expect(report.stream[2]).toMatchObject({
      changes: [{ field: "thinkingLevel", from: "balanced", to: "thorough" }],
    });
    expect(turns.map((turn) => turn.settings?.thinkingLevel)).toEqual(["balanced", "thorough"]);
    expect(turns[0]?.during).toEqual([]);
    expect(turns[1]?.during).toEqual([
      { field: "thinkingLevel", from: "thorough", to: "conservative", during: "run-2" },
    ]);
  });
});
