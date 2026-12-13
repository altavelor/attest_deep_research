import type { ChatModelProvider, ChatRequest } from "@core/agent";
import { joinPromptParts, snapshotRunPrompt } from "@core/diagnosticsPrompt";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { currentDateLine, type ResearchChatHistoryMessage } from "@core/research";
import {
  boundedReason,
  briefText,
  escapePromptText,
  maxGeneratedBranches,
  deepResearchRejected,
  label,
  literalMarkdown,
  parsePlanDraft,
  planGenerationPrompt,
  planRevisionRequest,
  type ResearchBrief,
  type ResearchLabels,
  type ResearchPlan,
  type ResearchPreset,
  type ResearchSourceScope,
} from "@core/research/deepResearch";

export interface ResearchPlanServiceOptions {
  chatModel: ChatModelProvider;
  model: string;
  chatOptions: Pick<ChatRequest, "temperature" | "maxTokens">;
  chatHistory?: readonly ResearchChatHistoryMessage[];
  signal?: AbortSignal;
  chatScope: ResearchSourceScope;
  preset: ResearchPreset;
  generationsUsed: number;
  brief?: ResearchBrief | null;
  labels: ResearchLabels;
  createId(): string;
  now(): Date;
  onPrompt?(prompt: RunPromptSnapshot): void;
}

/**
 * Generates a reviewable research plan with one model call. The reply is untrusted: it is parsed
 * into a validated plan with host identifiers and preset limits, and any failure reads in the
 * research language.
 */
export class ResearchPlanService {
  constructor(private readonly options: ResearchPlanServiceOptions) {}

  async generate(
    question: string,
    instruction: string | null,
    current?: ResearchPlan,
  ): Promise<ResearchPlan> {
    const { options } = this;
    const maxBranches = maxGeneratedBranches(options.preset);
    const brief = briefText(options.brief ?? null);
    const framed = Boolean(instruction && current);
    const questionText = framed ? escapePromptText(question) : question;
    let revision = "";
    if (instruction) {
      revision = current
        ? planRevisionRequest(current, instruction, maxBranches)
        : `Revise the plan: ${instruction}`;
    }
    const { text: request, sections: requestSections } = joinPromptParts(
      [
        { id: "question", text: questionText },
        { id: "assumptions", text: brief },
        { id: "revision", text: revision },
      ],
      "\n\n",
    );
    const { text: system, sections: systemSections } = joinPromptParts(
      [
        { id: "instructions", text: planGenerationPrompt(maxBranches) },
        { id: "date", text: currentDateLine(options.now()) },
      ],
      "\n",
    );
    if (instruction === null) {
      const history = options.chatHistory ?? [];
      options.onPrompt?.(
        snapshotRunPrompt({
          system,
          systemSections,
          ...(history.length > 0
            ? {
                history: {
                  messages: history.length,
                  chars: history.reduce((sum, message) => sum + message.content.length, 0),
                },
              }
            : {}),
          input: [{ role: "user", content: request, sections: requestSections }],
        }),
      );
    }
    let reply = "";
    try {
      for await (const chunk of options.chatModel.streamChat({
        model: options.model,
        temperature: options.chatOptions.temperature,
        maxTokens: options.chatOptions.maxTokens,
        messages: [
          { role: "system", content: system },
          ...(options.chatHistory ?? []).map((message) => ({
            ...message,
            content: framed
              ? message.content.replace(/<\/?current_plan>/gu, escapePromptText)
              : message.content,
          })),
          { role: "user", content: request },
        ],
        ...(options.signal ? { signal: options.signal } : {}),
      })) {
        reply += chunk.content;
      }
    } catch (error) {
      if ((error as { name?: unknown }).name === "AbortError") throw error;
      throw this.failure(error instanceof Error ? error.message : "model error");
    }
    const parsed = parsePlanDraft(reply, {
      planId: options.createId(),
      preset: options.preset,
      chatScope: options.chatScope,
      generationsUsed: options.generationsUsed,
    });
    if (!parsed.ok) throw this.failure(parsed.message);
    return parsed.value;
  }

  private failure(reason: string): Error {
    return deepResearchRejected(
      "research-generation-failed",
      label(this.options.labels, "planFailedReason", {
        reason: literalMarkdown(boundedReason(reason)),
      }),
    );
  }
}
