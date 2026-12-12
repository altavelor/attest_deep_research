import type { MessageKey, Translate } from "@adapters/i18n";
import {
  splitSystemPrompt,
  type PromptPart,
  type PromptPartKind,
  type SubAgentInitialPrompt,
  type SubAgentPromptMessage,
} from "@core/research";
import { splitBranchTask } from "@core/research/deepResearch";

const PART_NAMES: Record<Exclude<PromptPartKind, "section">, MessageKey> = {
  rules: "chat.subAgents.prompt.part.rules",
  framing: "chat.subAgents.prompt.part.framing",
  task: "chat.subAgents.prompt.part.task",
  objectives: "chat.subAgents.prompt.part.objectives",
  "expected-output": "chat.subAgents.prompt.part.expectedOutput",
  gaps: "chat.subAgents.prompt.part.gaps",
  "handoff-rules": "chat.subAgents.prompt.part.handoffRules",
  handoff: "chat.subAgents.prompt.part.handoff",
  "claims-format": "chat.subAgents.prompt.part.claimsFormat",
  "data-table-format": "chat.subAgents.prompt.part.dataTableFormat",
  "source-reading": "chat.subAgents.prompt.part.sourceReading",
  language: "chat.subAgents.prompt.part.language",
  hypothesis: "chat.subAgents.prompt.part.hypothesis",
  "unread-sources": "chat.subAgents.prompt.part.unreadSources",
  "earlier-runs": "chat.subAgents.prompt.part.earlierRuns",
};

/** Short header summary of the selected run's initial prompt, with the branches it received from. */
export function promptSummary(
  prompt: SubAgentInitialPrompt | undefined,
  runNumber: number,
  command: string,
  t: Translate,
): string {
  const messages = prompt?.state === "captured" ? prompt.messages : [];
  const parts = [t("chat.subAgents.prompt.summary", { run: runNumber, count: messages.length })];
  const received = messages
    .flatMap((message) => messageParts(message, command))
    .filter((part) => part.kind === "handoff").length;
  if (received > 0) parts.push(t("chat.subAgents.prompt.received", { count: received }));
  if (prompt?.redacted) parts.push(t("chat.subAgents.prompt.redacted"));
  return parts.join(" · ");
}

/**
 * Renders the redacted initial prompt as plain text with its role labels and markers, a recognised
 * message as one collapsible row per part. A run without a captured prompt gets an explicit
 * explanation instead of an empty field.
 */
export function renderPromptBody(
  bodyEl: HTMLElement,
  prompt: SubAgentInitialPrompt | undefined,
  command: string,
  t: Translate,
): void {
  if (!prompt || prompt.state !== "captured") {
    const state = prompt?.state ?? "unavailable";
    bodyEl.createDiv({
      cls: "attest-sub-agents__prompt-state",
      text: t(`chat.subAgents.prompt.${state}`),
    });
    return;
  }
  const listEl = bodyEl.createDiv({ cls: "attest-sub-agents__prompt" });
  for (const message of prompt.messages) {
    const rowEl = listEl.createDiv({ cls: "attest-sub-agents__prompt-message" });
    rowEl.createDiv({
      cls: "attest-sub-agents__prompt-role",
      text: t(`chat.subAgents.role.${message.role}`),
    });
    const parts = messageParts(message, command);
    if (parts.length === 0) renderContent(rowEl, message.content);
    for (const part of parts) renderPart(rowEl, part, t);
  }
  if (prompt.redacted) {
    listEl.createSpan({
      cls: "attest-sub-agents__prompt-redacted",
      text: t("chat.subAgents.prompt.redacted"),
    });
  }
  if (prompt.truncated) {
    listEl.createDiv({
      cls: "attest-sub-agents__prompt-truncated",
      text: t("chat.subAgents.prompt.truncated"),
    });
  }
}

/** Splits a system or user message into its named parts; any other message has none. */
function messageParts({ role, content }: SubAgentPromptMessage, command: string): PromptPart[] {
  if (role === "system") return splitSystemPrompt(content);
  return role === "user" ? splitBranchTask(content, command) : [];
}

/** Renders one part as a native disclosure row, open for a task and for handed-over results. */
function renderPart(parentEl: HTMLElement, part: PromptPart, t: Translate): void {
  const partEl = parentEl.createEl("details", { cls: "attest-sub-agents__prompt-part" });
  partEl.open = part.kind === "task" || part.kind === "handoff";
  const summaryEl = partEl.createEl("summary");
  const title = part.title ?? "";
  summaryEl.createSpan({
    text: part.kind === "section" ? title : t(PART_NAMES[part.kind], { title }),
    attr: { dir: "auto" },
  });
  summaryEl.appendText(" ");
  summaryEl.createSpan({
    cls: "attest-sub-agents__prompt-part-size",
    text: t("chat.subAgents.prompt.part.size", { count: part.text.length }),
  });
  renderContent(partEl, part.text);
}

function renderContent(parentEl: HTMLElement, text: string): void {
  parentEl.createEl("pre", {
    cls: "attest-sub-agents__prompt-content",
    attr: { dir: "auto" },
  }).textContent = text;
}
