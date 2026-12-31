import { expect, it } from "vitest";
import { lastActionMessageIndex, lastTurnOf, lastTurnRefusal } from "@core/chat/lastTurn";
import type { ChatDisplayMessage } from "@core/conversation";

const earlierQuestion: ChatDisplayMessage = {
  role: "user",
  content: "Previous question",
  createdAt: "2026-12-21T09:00:00.000Z",
};
const question: ChatDisplayMessage = {
  id: "message-latest",
  role: "user",
  kind: "message",
  content: "Latest question",
  contextPaths: ["Notes.md"],
  createdAt: "2026-12-21T10:00:00.000Z",
};
const answer: ChatDisplayMessage = {
  id: "answer-r7",
  role: "assistant",
  content: "Reply",
  createdAt: "2026-12-21T10:00:01.000Z",
};
const summary: ChatDisplayMessage = {
  role: "user",
  kind: "compact-summary",
  content: "Summary",
  createdAt: "2026-12-21T10:00:02.000Z",
};
const notice: ChatDisplayMessage = {
  id: "notice-1",
  role: "assistant",
  kind: "notice",
  content: "Notice",
  createdAt: "2026-12-21T10:00:03.000Z",
};

it("finds the latest question and includes all of its subsequent messages", () => {
  const turn = lastTurnOf([
    earlierQuestion,
    { ...answer, id: "answer-earlier" },
    question,
    answer,
    { ...answer, id: "answer-r3" },
    answer,
    summary,
    notice,
  ]);
  expect(turn).toEqual({
    startIndex: 2,
    attachments: [],
    question: "Latest question",
    contextPaths: ["Notes.md"],
    startedAt: question.createdAt,
    runIds: ["r7", "r3"],
    messageIds: ["message-latest", "answer-r7", "answer-r3", "answer-r7", "notice-1"],
    touchesResearch: false,
  });
  expect(turn?.contextPaths).not.toBe(question.contextPaths);
  expect(
    lastTurnOf([{ ...question, clarificationReply: { answers: {}, skipped: true } }])?.question,
  ).toBe("");
});

it("returns the first applicable rollback refusal", () => {
  const cases: Array<{
    description: string;
    messages: ChatDisplayMessage[];
    researchUpdatedAt?: string;
    refusal: ReturnType<typeof lastTurnRefusal>;
  }> = [
    { description: "no question", messages: [summary, notice], refusal: "no-turn" },
    {
      description: "a normal first turn can be rolled back after a non-conversation entry",
      messages: [summary, question, answer],
      refusal: null,
    },
    {
      description: "a research turn outranks compaction",
      messages: [earlierQuestion, { ...question, researchTurn: true, compacted: true }],
      refusal: "research-turn",
    },
    {
      description: "a research artifact belongs to the turn",
      messages: [
        earlierQuestion,
        question,
        { ...answer, research: { researchId: "research-id", artifact: "plan", revision: 1 } },
      ],
      refusal: "research-turn",
    },
    {
      description: "research updated at the turn start",
      messages: [earlierQuestion, question],
      researchUpdatedAt: question.createdAt,
      refusal: "research-turn",
    },
    {
      description: "research updated one millisecond before the turn",
      messages: [earlierQuestion, question],
      researchUpdatedAt: "2026-12-21T09:59:59.999Z",
      refusal: null,
    },
    {
      description: "unparseable date is ignored for a compacted turn",
      messages: [earlierQuestion, question, { ...answer, compacted: true }],
      researchUpdatedAt: "invalid",
      refusal: "compacted-turn",
    },
  ];
  for (const { description, messages, researchUpdatedAt, refusal } of cases) {
    expect(lastTurnRefusal(messages, researchUpdatedAt ?? null), description).toBe(refusal);
  }
});

it("anchors actions on the final conversational message", () => {
  expect(lastActionMessageIndex([question, answer, summary, notice])).toBe(1);
  expect(lastActionMessageIndex([summary, question, notice])).toBe(1);
  expect(lastActionMessageIndex([summary, notice])).toBe(-1);
});
