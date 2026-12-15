import type { FinishedReport } from "@application/contracts/research";
import { artifactCitationIds } from "@core/chat/artifactCitations";
import { expandArtifactMarkers } from "@core/media";
import type { ChatDisplayMessage } from "@core/conversation";
import { researchReportMessage } from "@application/use-cases/research/deep-research";

/**
 * Reads the latest report a chat holds for a research: its text with the data of its charts and
 * blocks written out together with the sources they cite, and the revision its message refers to.
 * Nothing comes back when the chat has no such message or the message is empty.
 */
export function finishedReportOf(
  messages: readonly ChatDisplayMessage[],
  researchId: string,
): FinishedReport | null {
  const message = researchReportMessage(messages, researchId);
  if (!message?.research || message.content.trim() === "") return null;
  return {
    markdown: expandArtifactMarkers(message.content, message.answer?.artifacts ?? [], (artifact) =>
      artifactCitationIds([artifact])
        .map((id) => `[${id}]`)
        .join(" "),
    ),
    revision: message.research.revision,
  };
}
