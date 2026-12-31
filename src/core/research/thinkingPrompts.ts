import { ChatImagePart, ChatMessage } from "@core/agent/protocol";
import type { McpTurnSource } from "@core/mcp";
import type { PageToolScope, PageToolSet } from "@core/agent/tool";
import { joinPromptParts } from "@core/diagnosticsPrompt";
import type { PromptSectionMark } from "@core/diagnosticsPromptTypes";
import {
  ASK_CLARIFICATION_TOOL,
  CHECK_URLS_TOOL,
  CREATE_NOTE_TOOL,
  DELETE_NOTE_TOOL,
  DOWNLOAD_DOCUMENT_TOOL,
  FIND_CLAIMS_TOOL,
  FETCH_IMAGES_TOOL,
  IMAGE_SEARCH_TOOL,
  INDEX_SEARCH_TOOL,
  LIST_INDEX_URLS_TOOL,
  MAP_SOURCES_TOOL,
  NOTE_EDIT_TOOLS,
  PRESENT_CHART_TOOL,
  PRESENT_IMAGE_GALLERY_TOOL,
  PROBE_DOCUMENT_URL_TOOL,
  RUN_JS_TOOL,
  SAVE_VAULT_IMAGE_TOOL,
  SUB_AGENT_TOOL,
  UPDATE_NOTE_TOOL,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
  WEB_SEARCH_TOOL,
} from "@core/agent/toolNames";
import { RetrievedChunk } from "@core/model/source";
import type { ConversationRegistryPromptView } from "@core/chat/sourceRegistry";
import { ANSWER_VOICE_RULES } from "./answerVoice";
import { AttachedImageListing, buildAttachedImagesSection, userImagesNote } from "./userImages";
import { AttachedFileManifestEntry, buildAttachmentManifestSection } from "./attachments";
import { currentDateLine, ResearchChatHistoryMessage } from "./prompts";
import {
  buildSubAgentSessionsSection,
  type SubAgentPromptSession,
} from "./subAgent/sessionsPrompt";
import {
  ARTIFACT_DURABILITY_POLICY,
  buildDownloadSection,
  buildSafeMutationPolicy,
} from "./thinking-prompt/promptActions";
import {
  PageContent,
  PromptCapabilities,
  registered,
  resolvePromptCapabilities,
} from "./thinking-prompt/promptCapabilities";
import { classifyPromptIntent, PromptIntent } from "./thinking-prompt/promptIntent";
import { buildMcpSourcesSection, mcpEvidenceTools } from "./thinking-prompt/promptMcp";
import {
  ACTION_HONESTY_POLICY,
  buildCitationPolicy,
  buildEvidenceModelPolicy,
  buildIdentitySection,
  buildLoopEconomyPolicy,
  buildDeliverableContractPolicy,
  buildFinalCheckPolicy,
  PROPORTIONALITY_POLICY,
  SOURCE_SELECTION_POLICY,
  TOOL_FAILURE_POLICY,
} from "./thinking-prompt/promptPolicy";
import {
  assemblePromptSections,
  optionalSection,
  PromptAssemblyIssue,
  PromptSection,
  section,
} from "./thinking-prompt/promptSection";
import {
  buildIndexDescriptionSection,
  buildIndexSection,
  buildIndexUrlAuditSection,
  buildSourceAvailabilityRule,
  buildWebSection,
} from "./thinking-prompt/promptSources";
import {
  buildConversationRegistrySection,
  buildExplicitEvidenceSection,
} from "./thinking-prompt/promptUntrustedData";
import {
  buildCalculationsSection,
  buildCompileKnowledgeSection,
  buildFindClaimsSection,
  buildMapSourcesSection,
  buildClarificationSection,
  buildRichMediaSection,
  buildSubAgentSection,
  buildVaultNavigationSection,
} from "./thinking-prompt/promptWorkflows";

export interface ThinkingToolContext {
  availableTools: readonly string[];
  indexDescription?: string;

  parallelToolCalls?: boolean;

  pageScope?: PageToolScope;

  pageToolSet?: PageToolSet;

  mcpSources?: readonly McpTurnSource[];

  mcpEvidence?: boolean;

  pageContent?: PageContent;
}

export interface BuildThinkingResearchMessagesOptions {
  systemPromptAdditions?: string;
  question: string;
  chatHistory?: ResearchChatHistoryMessage[];
  requiredTools: readonly string[];
  explicitEvidence?: RetrievedChunk[];
  conversationRegistry?: ConversationRegistryPromptView;
  subAgentSessions?: readonly SubAgentPromptSession[];

  attachedFiles?: AttachedFileManifestEntry[];
  userImages?: readonly ChatImagePart[];
  attachedImages?: ReadonlyArray<AttachedImageListing>;
  toolContext: ThinkingToolContext;

  answersParent?: boolean;

  now?: Date;

  onAssemblyIssue?: (issue: PromptAssemblyIssue) => void;
}

/**
 * Builds the ordered prompt sections for a profile. Exposed for tests and for the
 * token-budget measurement; the section list is the contract, the joined text is not.
 */
export function buildThinkingPromptSections(
  options: BuildThinkingResearchMessagesOptions,
): PromptSection[] {
  const { toolContext } = options;
  const capabilities = resolvePromptCapabilities({
    availableTools: toolContext.availableTools,
    ...(toolContext.pageScope ? { pageScope: toolContext.pageScope } : {}),
    ...(toolContext.pageToolSet ? { pageToolSet: toolContext.pageToolSet } : {}),
    ...(toolContext.pageContent ? { pageContent: toolContext.pageContent } : {}),
    ...(toolContext.parallelToolCalls !== undefined
      ? { parallelToolCalls: toolContext.parallelToolCalls }
      : {}),
  });
  const intent = classifyPromptIntent({
    question: options.question,
    requiredTools: options.requiredTools,
  });

  const mcpSources = toolContext.mcpSources ?? [];
  const mcpEvidence = toolContext.mcpEvidence === true ? mcpEvidenceTools(mcpSources) : [];

  const additions = options.systemPromptAdditions?.trim();
  return [
    ...policySections(options, capabilities, mcpEvidence),
    ...workflowSections(capabilities, intent, mcpSources, mcpEvidence.length > 0),
    optionalSection(
      "system-prompt-additions",
      "workflow",
      Boolean(additions),
      () => additions ?? "",
    ),
    ...untrustedSections(options, capabilities),
  ];
}

function policySections(
  options: BuildThinkingResearchMessagesOptions,
  capabilities: PromptCapabilities,
  mcpEvidence: readonly string[],
): PromptSection[] {
  return [
    section(
      "identity",
      "policy",
      buildIdentitySection({
        currentDateLine: currentDateLine(options.now),
        requiredTools: options.requiredTools,
        parallelToolCalls: capabilities.parallelToolCalls,
      }),
    ),
    section("action-honesty", "policy", ACTION_HONESTY_POLICY),
    section(
      "deliverable-contract",
      "policy",
      buildDeliverableContractPolicy(capabilities.richMedia),
    ),
    section("proportionality", "policy", PROPORTIONALITY_POLICY),
    optionalSection(
      "answer-voice",
      "policy",
      !options.answersParent,
      () => `## How the answer reads\n${ANSWER_VOICE_RULES}`,
    ),
    section("evidence-model", "policy", buildEvidenceModelPolicy(capabilities, mcpEvidence)),
    optionalSection(
      "source-selection",
      "policy",
      capabilities.web || capabilities.index,
      () => SOURCE_SELECTION_POLICY,
    ),
    optionalSection(
      "citation-policy",
      "policy",
      capabilities.web ||
        capabilities.webFetch ||
        capabilities.index ||
        capabilities.noteRead ||
        mcpEvidence.length > 0,
      () => buildCitationPolicy(capabilities, mcpEvidence.length > 0),
    ),
    section(
      "source-availability",
      "policy",
      buildSourceAvailabilityRule(
        capabilities.web,
        capabilities.index,
        capabilities.pageIndex,
        options.toolContext.mcpSources ?? [],
        capabilities.pageContent,
        capabilities.webFetch,
      ),
    ),
    optionalSection(
      "safe-mutations",
      "policy",
      capabilities.noteMutation,
      () => buildSafeMutationPolicy(capabilities),
      registered(capabilities.tools, [CREATE_NOTE_TOOL, UPDATE_NOTE_TOOL, DELETE_NOTE_TOOL]),
    ),
    optionalSection(
      "artifact-durability",
      "policy",
      capabilities.noteMutation,
      () => ARTIFACT_DURABILITY_POLICY,
    ),
    section("tool-failure", "policy", TOOL_FAILURE_POLICY),
    section("loop-economy", "policy", buildLoopEconomyPolicy(capabilities)),
    section("final-check", "policy", buildFinalCheckPolicy(capabilities.richMedia)),
  ];
}

function workflowSections(
  capabilities: PromptCapabilities,
  intent: PromptIntent,
  mcpSources: readonly McpTurnSource[],
  mcpCited: boolean,
): PromptSection[] {
  return [
    optionalSection(
      "clarification",
      "workflow",
      capabilities.clarification,
      buildClarificationSection,
      [ASK_CLARIFICATION_TOOL],
    ),
    optionalSection(
      "vault-navigation",
      "workflow",
      capabilities.noteRead,
      () => buildVaultNavigationSection(capabilities),
      registered(capabilities.tools, NOTE_EDIT_TOOLS),
    ),
    optionalSection(
      "index-usage",
      "workflow",
      capabilities.index,
      () => buildIndexSection(capabilities),
      [INDEX_SEARCH_TOOL],
    ),
    optionalSection(
      "index-url-audit",
      "workflow",
      capabilities.indexUrlAudit,
      () => buildIndexUrlAuditSection(capabilities),
      registered(capabilities.tools, [LIST_INDEX_URLS_TOOL, CHECK_URLS_TOOL]),
    ),
    optionalSection(
      "web-usage",
      "workflow",
      capabilities.web,
      () => buildWebSection(capabilities),
      registered(capabilities.tools, [WEB_SEARCH_TOOL, WEB_FETCH_TOOL, WEB_LOAD_TOOL]),
    ),
    optionalSection(
      "mcp-sources",
      "workflow",
      mcpSources.length > 0,
      () => buildMcpSourcesSection(mcpSources, mcpCited),
      mcpSources.flatMap((source) => source.tools),
    ),
    optionalSection(
      "download",
      "workflow",
      capabilities.download,
      () => buildDownloadSection(capabilities, intent.download),
      registered(capabilities.tools, [DOWNLOAD_DOCUMENT_TOOL, PROBE_DOCUMENT_URL_TOOL]),
    ),
    optionalSection(
      "vault-images",
      "workflow",
      capabilities.tools.has(SAVE_VAULT_IMAGE_TOOL),
      () =>
        `For a requested local image copy or original drawing, call ${SAVE_VAULT_IMAGE_TOOL} first. ` +
        "When asked to put the image in a note, use the returned embed exactly as written in the note content. " +
        "Keep source attribution alongside the embed when it is available. Report a save only after the tool succeeds.",
      [SAVE_VAULT_IMAGE_TOOL],
    ),
    optionalSection(
      "sub-agent",
      "workflow",
      capabilities.subAgent,
      () => buildSubAgentSection(capabilities),
      [SUB_AGENT_TOOL],
    ),
    optionalSection(
      "map-sources",
      "workflow",
      capabilities.mapSources,
      () => buildMapSourcesSection(intent.compareDocuments),
      [MAP_SOURCES_TOOL],
    ),
    optionalSection(
      "find-claims",
      "workflow",
      capabilities.findClaims,
      () => buildFindClaimsSection(capabilities, intent.findContradictions),
      [FIND_CLAIMS_TOOL],
    ),
    optionalSection(
      "compile-knowledge",
      "workflow",
      capabilities.index && capabilities.noteMutation && intent.compileKnowledge,
      () => buildCompileKnowledgeSection(capabilities),
      registered(capabilities.tools, [INDEX_SEARCH_TOOL, CREATE_NOTE_TOOL, UPDATE_NOTE_TOOL]),
    ),
    optionalSection(
      "rich-media",
      "workflow",
      capabilities.richMedia,
      () => buildRichMediaSection(capabilities, intent.showVisuals),
      registered(capabilities.tools, [
        IMAGE_SEARCH_TOOL,
        PRESENT_IMAGE_GALLERY_TOOL,
        FETCH_IMAGES_TOOL,
        PRESENT_CHART_TOOL,
      ]),
    ),
    optionalSection(
      "calculations",
      "workflow",
      capabilities.calculations,
      buildCalculationsSection,
      [RUN_JS_TOOL],
    ),
  ];
}

function untrustedSections(
  options: BuildThinkingResearchMessagesOptions,
  capabilities: PromptCapabilities,
): PromptSection[] {
  const indexDescription = options.toolContext.indexDescription;
  return [
    optionalSection(
      "index-description",
      "untrusted-data",
      capabilities.index && Boolean(indexDescription),
      () => buildIndexDescriptionSection(indexDescription ?? ""),
    ),
    optionalSection(
      "attachment-manifest",
      "untrusted-data",
      Boolean(options.attachedFiles?.length),
      () =>
        buildAttachmentManifestSection(options.attachedFiles ?? [], {
          noteToolsAvailable: capabilities.noteRead,
        }),
    ),
    optionalSection(
      "attached-images",
      "untrusted-data",
      options.attachedImages?.some((image) => image.turn === "earlier") === true &&
        capabilities.tools.has(FETCH_IMAGES_TOOL),
      () => buildAttachedImagesSection(options.attachedImages ?? []),
      [FETCH_IMAGES_TOOL],
    ),
    optionalSection(
      "explicit-evidence",
      "untrusted-data",
      Boolean(options.explicitEvidence?.length),
      () => buildExplicitEvidenceSection(options.explicitEvidence ?? []),
    ),
    optionalSection(
      "conversation-registry",
      "untrusted-data",
      Boolean(options.conversationRegistry?.catalog.length),
      () => buildConversationRegistrySection(options.conversationRegistry!),
    ),
    optionalSection(
      "sub-agent-sessions",
      "reference",
      Boolean(options.subAgentSessions?.length) &&
        options.toolContext.availableTools.includes(SUB_AGENT_TOOL),
      () => buildSubAgentSessionsSection(options.subAgentSessions ?? []),
      [SUB_AGENT_TOOL],
    ),
  ];
}

/**
 * Assembles the Thinking prompt once and returns the messages together with the offset of each kept
 * section inside the system message. The marks are cut from the same section contents that form the system text.
 */
export function buildThinkingResearchPrompt(options: BuildThinkingResearchMessagesOptions): {
  messages: ChatMessage[];
  systemSections: PromptSectionMark[];
} {
  const assembled = assemblePromptSections(buildThinkingPromptSections(options), {
    availableTools: new Set(options.toolContext.availableTools),
  });
  for (const issue of assembled.issues) {
    options.onAssemblyIssue?.(issue);
  }
  const note = userImagesNote(options.userImages, options.attachedImages);

  return {
    messages: [
      { role: "system", content: assembled.text },
      ...(options.chatHistory ?? []).map((message) => ({ ...message })),
      {
        role: "user",
        content: note ? `${options.question}\n\n${note}` : options.question,
        ...(options.userImages?.length ? { images: [...options.userImages] } : {}),
      },
    ],
    systemSections: joinPromptParts(
      assembled.sections.map((kept) => ({ id: kept.id, text: kept.content.trim() })),
      "\n\n",
    ).sections,
  };
}

export function buildThinkingResearchMessages(
  options: BuildThinkingResearchMessagesOptions,
): ChatMessage[] {
  return buildThinkingResearchPrompt(options).messages;
}
