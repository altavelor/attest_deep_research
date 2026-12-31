import { expect, it } from "vitest";
import type { ResearchAnswer } from "@core/answer";
import { rollbackLastTurn, type RollbackSource } from "@core/chat/chatRollback";
import {
  createConversationSourceRegistry,
  recordConversationCitationUsages,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { answerMessageId, type ChatDisplayMessage } from "@core/conversation";
import type {
  SubAgentDispatchEntry,
  SubAgentImportRecord,
  SubAgentNoticeEntry,
} from "@core/research/subAgent";
import { subAgentSection } from "../support/chatDocuments";
import { markdownChunk } from "../support/indexingFakes";
import { AT, subAgentSessionWithRun } from "../support/subAgentSessions";

const previousQuestion: ChatDisplayMessage = {
  role: "user",
  content: "Earlier question",
  createdAt: "2026-10-26T09:00:00.000Z",
};
const earlierAnswer: ResearchAnswer = {
  question: previousQuestion.content,
  answer: "Earlier reply",
  citations: [],
  followUpQuestions: [],
  createdAt: "2026-10-26T09:00:01.000Z",
};
const previousMessage: ChatDisplayMessage = {
  role: "assistant",
  id: answerMessageId("parent-earlier"),
  content: earlierAnswer.answer,
  createdAt: earlierAnswer.createdAt,
  answer: earlierAnswer,
};
const latestQuestion: ChatDisplayMessage = {
  role: "user",
  id: "message-latest",
  content: "Latest question",
  contextPaths: ["Note.md"],
  createdAt: AT,
};
const latestMessage: ChatDisplayMessage = {
  role: "assistant",
  id: answerMessageId("parent-last"),
  content: "Latest reply",
  createdAt: "2026-10-26T10:00:01.000Z",
};
const source: RollbackSource = {
  messages: [previousQuestion, previousMessage, latestQuestion, latestMessage],
  sourceRegistry: createConversationSourceRegistry(),
  subAgentDispatches: [],
  subAgentNotices: [],
  subAgents: null,
  researchUpdatedAt: null,
};

it("restores the preceding chat and returns the latest question, context and pictures", () => {
  const attachments = [
    {
      id: "shot",
      chatImage: "shot",
      mimeType: "image/png" as const,
      width: 40,
      height: 30,
      bytes: 24,
    },
  ];
  const keptNotice: SubAgentNoticeEntry = {
    eventKey: "notice-earlier",
    parentRunId: "parent-earlier",
    description: "Notice",
    createdAt: AT,
    sessionId: null,
    runId: null,
    sequence: 1,
    kind: "batch",
  };
  const keptDispatch: SubAgentDispatchEntry = {
    eventKey: "dispatch-earlier",
    sessionId: "earlier-session",
    runId: "earlier-run",
    parentRunId: "parent-earlier",
    body: "Task",
    createdAt: AT,
    commandKind: "initial",
    attempt: 1,
    sequence: 2,
  };
  const trailingNotice: ChatDisplayMessage = {
    role: "assistant",
    kind: "notice",
    content: "Turn ended",
    createdAt: latestMessage.createdAt,
  };
  const olderMessage: ChatDisplayMessage = {
    ...previousMessage,
    id: answerMessageId("oldest-parent"),
    answer: { ...earlierAnswer, answer: "Oldest reply" },
    content: "Oldest reply",
  };
  const keptMessages = [
    olderMessage,
    previousQuestion,
    previousMessage,
    { ...trailingNotice, createdAt: previousMessage.createdAt },
  ];
  const retainedSection = subAgentSection([
    subAgentSessionWithRun("earlier-session", "parent-earlier", "earlier-run"),
  ]);

  const result = rollbackLastTurn({
    ...source,
    messages: [...keptMessages, { ...latestQuestion, attachments }, latestMessage, trailingNotice],
    subAgentNotices: [
      keptNotice,
      { ...keptNotice, eventKey: "notice-last", parentRunId: "parent-last", sequence: 3 },
    ],
    subAgentDispatches: [
      { ...keptDispatch, eventKey: "dispatch-last", parentRunId: "parent-last" },
      keptDispatch,
    ],
    subAgents: retainedSection,
  });

  expect(result).toEqual({
    ok: true,
    chat: {
      messages: keptMessages,
      lastAnswer: earlierAnswer,
      sourceRegistry: source.sourceRegistry,
      subAgentDispatches: [keptDispatch],
      subAgentNotices: [keptNotice],
      subAgents: retainedSection,
      question: latestQuestion.content,
      contextPaths: latestQuestion.contextPaths,
      attachments,
      startedAt: latestQuestion.createdAt,
      counts: { messages: 3, subAgentSessions: 0 },
    },
  });
  expect(
    rollbackLastTurn({ ...source, messages: [previousQuestion, latestQuestion] }),
  ).toMatchObject({
    ok: true,
    chat: { lastAnswer: null, subAgents: null },
  });
});

it("returns the turn refusal before checking for a continued sub-agent session", () => {
  const continued = subAgentSessionWithRun("session-last", "parent-last", "child-last");
  const [lastRun] = continued.runs;
  const subAgents = subAgentSection([
    {
      ...continued,
      session: { ...continued.session, runCount: 2 },
      runs: [
        { ...lastRun, subAgentRunId: "child-earlier", parentRunId: "parent-earlier" },
        lastRun,
      ],
    },
  ]);
  const messages = [
    previousQuestion,
    previousMessage,
    latestQuestion,
    { ...latestMessage, compacted: true },
  ];
  const cases = [
    { messages: [], refusal: "no-turn" },
    {
      messages: [{ ...latestQuestion, researchTurn: true as const }, latestMessage],
      refusal: "research-turn",
    },
    { messages, researchUpdatedAt: latestQuestion.createdAt, refusal: "research-turn" },
    { messages, refusal: "compacted-turn" },
    { messages: source.messages, refusal: "sub-agent-continued" },
  ];
  for (const { messages, researchUpdatedAt, refusal } of cases) {
    expect(
      rollbackLastTurn({
        ...source,
        messages,
        researchUpdatedAt: researchUpdatedAt ?? null,
        subAgents,
      }),
    ).toEqual({ ok: false, refusal });
  }
});

it("drops removed sessions and newly uncited aliases while preserving shared legacy citation keys", () => {
  const earlier = subAgentSessionWithRun("session-earlier", "parent-earlier", "child-earlier");
  const latest = subAgentSessionWithRun("session-last", "parent-last", "child-last");
  const removedImport: SubAgentImportRecord = {
    state: "committed",
    importId: "latest-import",
    chatId: "chat-1",
    sessionId: latest.session.subAgentSessionId,
    runId: "child-last",
    evidenceDigest: "evidence-digest",
    generation: 1,
    evidence: [],
    aliases: [],
    answerText: "",
    createdAt: AT,
  };
  const { id: _previousId, ...legacyKept } = { ...previousMessage, createdAt: AT };
  const legacyRemoved: ChatDisplayMessage = {
    role: "assistant",
    content: "Legacy reply",
    createdAt: "2026-10-26T10:00:02.000Z",
  };
  const legacyRemovedWithSharedKey = { ...legacyRemoved, createdAt: legacyKept.createdAt };
  const keptAlias = "subagent:latest-import:1";
  const removedAlias = "subagent:latest-import:2";
  const { registry, revisionIdByEvidenceId } = registerConversationEvidence(
    source.sourceRegistry,
    [
      { ...markdownChunk(keptAlias, "Kept note.md"), score: 1 },
      { ...markdownChunk(removedAlias, "Removed note.md"), score: 1 },
    ],
    AT,
  );
  const citedByEarlier = recordConversationCitationUsages(
    registry,
    legacyKept.createdAt,
    "",
    new Map(),
    [revisionIdByEvidenceId.get(keptAlias)!],
  );
  const modernCitation = recordConversationCitationUsages(
    citedByEarlier,
    latestMessage.id!,
    "",
    new Map(),
    [revisionIdByEvidenceId.get(removedAlias)!],
  );
  const sourceRegistry = recordConversationCitationUsages(
    modernCitation,
    legacyRemoved.createdAt,
    "",
    new Map(),
    [revisionIdByEvidenceId.get(removedAlias)!],
  );
  const subAgents = subAgentSection([earlier, latest], { imports: [removedImport] });

  const result = rollbackLastTurn({
    ...source,
    messages: [
      previousQuestion,
      legacyKept,
      latestQuestion,
      latestMessage,
      legacyRemovedWithSharedKey,
      legacyRemoved,
    ],
    sourceRegistry,
    subAgents,
  });
  expect(result).toMatchObject({
    ok: true,
    chat: {
      counts: { messages: 4, subAgentSessions: 1 },
      subAgents: { records: [earlier], imports: [], revision: subAgents.revision + 1 },
    },
  });
  if (!result.ok) throw new Error(result.refusal);
  expect(result.chat.sourceRegistry.sources).toEqual([citedByEarlier.sources[0]]);
  expect(subAgents.imports).toEqual([removedImport]);
  expect(sourceRegistry.sources).toHaveLength(2);
});
