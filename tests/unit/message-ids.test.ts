import { expect, it } from "vitest";
import { answerMessageId, runIdOfAnswerMessage } from "@core/conversation/reducers";

it("recovers a run id only from an answer message id", () => {
  expect(answerMessageId("r1")).toBe("answer-r1");
  expect(runIdOfAnswerMessage(answerMessageId("r1"))).toBe("r1");
  expect(runIdOfAnswerMessage("message-x")).toBeNull();
  expect(runIdOfAnswerMessage(undefined)).toBeNull();
});
