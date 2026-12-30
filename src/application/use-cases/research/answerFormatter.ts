import { citationTarget } from "./citationLinks";
import { linkifyUrlCitations } from "./urlCitations";
import { attachedDisplaySource, isAttachedFilePath } from "@core/chat/attachedFile";
import { AnswerWebReference, ResearchAnswer } from "@core/answer";
import {
  ATTACHMENT_SOURCE_URL,
  expandArtifactMarkers,
  sanitizeAnswerArtifacts,
  type AnswerImage,
} from "@core/media";
import { Citation, SourceReference } from "@core/model";
import { formatCitation, mcpSourceCaption, mcpSourceDisplay } from "@core/retrieval";
import {
  normalizeCitationDensity,
  replaceCitationTokens,
  separateFollowUpSection,
} from "@core/research";
import { blockSourceFooter, literalMarkdown } from "@core/research/deepResearch";

export function formatResearchAnswerNote(answer: ResearchAnswer): string {
  const citations = dedupeCitations(answer.citations);
  const webReferences = answer.webReferences ?? [];
  const followUps = separateFollowUpSection(answer.answer, answer.followUpQuestions);
  return [
    "# Attest Research",
    "",
    `**Created:** ${answer.createdAt}`,
    "",
    "## Question",
    "",
    answer.question,
    "",
    "## Answer",
    "",
    renderAnswerBody(answer, followUps.body, citations, webReferences),
    "",
    ...gallerySections(answer),
    "## Citations",
    "",
    citationsMarkdown(citations, webReferences),
    "",
    ...(followUps.questions
      ? ["## Follow-up Questions", "", followUpsMarkdown(followUps.questions), ""]
      : []),
  ].join("\n");
}

function renderAnswerBody(
  answer: ResearchAnswer,
  body: string,
  dedupedCitations: Citation[],
  webReferences: readonly AnswerWebReference[],
): string {
  const numberByKey = new Map(
    dedupedCitations.map((citation, index) => [citationKey(citation), index + 1]),
  );
  const numberById = new Map<string, number>();
  for (const citation of answer.citations) {
    const number = numberByKey.get(citationKey(citation));
    if (number !== undefined) numberById.set(citation.id, number);
  }
  webReferences.forEach((reference, index) => {
    numberById.set(reference.id, dedupedCitations.length + index + 1);
  });

  const normalizedAnswer = normalizeCitationDensity(body, new Set(numberById.keys()));
  const numbered = replaceCitationTokens(
    normalizedAnswer,
    new Set(numberById.keys()),
    (label) => `[${numberById.get(label)}]`,
  );

  const sources = new Map(answer.citations.map(({ id, source }) => [id, source]));
  return expandArtifactMarkers(linkifyUrlCitations(numbered), answer.artifacts ?? [], (artifact) =>
    blockSourceFooter(artifact, sources),
  );
}

/**
 * Exports the answer's galleries as attribution and source-link tables; charts
 * and blocks stand in the answer body. Image bytes are never written into the note.
 */
function gallerySections(answer: ResearchAnswer): string[] {
  const artifacts = sanitizeAnswerArtifacts(answer.artifacts);
  if (!artifacts) return [];

  const sections: string[] = [];
  for (const artifact of artifacts) {
    if (artifact.type !== "image-gallery") continue;
    sections.push(
      `## ${artifact.title ? literalMarkdown(artifact.title) : "Images"}`,
      "",
      "| Image | Source | Licence |",
      "| --- | --- | --- |",
      ...artifact.images.map((image) =>
        [
          "",
          literalMarkdown(image.alt || image.sourceLabel),
          galleryImageLink(image),
          literalMarkdown(licenceCell(image)),
          "",
        ].join(" | "),
      ),
      "",
    );
  }
  return sections;
}

function licenceCell(image: AnswerImage): string {
  if (image.licensed === true) return image.licenceName ?? "—";
  return image.sourceUrl === ATTACHMENT_SOURCE_URL ? "—" : "Page reference";
}

/**
 * Attribution comes from fetched pages and providers, so it is untrusted text.
 * A label that cannot be escaped safely, or a destination that could terminate
 * the link, degrades to plain text rather than emitting extra Markdown.
 */
function galleryImageLink(image: AnswerImage): string {
  if (image.sourceUrl === ATTACHMENT_SOURCE_URL) return "Attached image";
  const label = literalMarkdown(image.sourceLabel);
  if (isAttachedFilePath(image.sourceUrl)) return label;
  if (/^https?:\/\//i.test(image.sourceUrl)) {
    const destination = markdownLinkDestination(image.sourceUrl);
    return destination ? `[${label}](${destination})` : label;
  }
  return /[[\]|]/.test(image.sourceUrl) ? label : `[[${image.sourceUrl}]]`;
}

function markdownLinkDestination(url: string): string | undefined {
  if (/[\s<>]/.test(url)) return undefined;
  return url.replace(/[()|`\\]/g, (character) => `%${character.charCodeAt(0).toString(16)}`);
}

function escapeLinkText(value: string): string {
  return escapeTableCell(value).replace(/([[\]])/g, "\\$1");
}

function escapeTableCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ");
}

export function researchAnswerNotePath(answer: ResearchAnswer): string {
  const date = answer.createdAt.slice(0, 10);
  const slug = slugify(answer.question) || "research-answer";

  return `Attest/${date}-${slug}.md`;
}

export function formatResearchAnswerAppendBlock(answer: ResearchAnswer): string {
  return `\n\n${formatResearchAnswerNote(answer)}`;
}

function citationsMarkdown(
  citations: Citation[],
  webReferences: readonly AnswerWebReference[],
): string {
  const entries = [
    ...citations.map((citation) => citationLink(citation.source)),
    ...webReferences.map((reference) => webReferenceLink(reference)),
  ];
  if (entries.length === 0) {
    return "No citations.";
  }

  return entries.map((entry, index) => `${index + 1}. ${entry}`).join("\n");
}

/**
 * Renders a cited source. Titles and URLs come from fetched pages, so a label is
 * escaped and a destination that could terminate the link degrades to plain text.
 */
function citationLink(source: SourceReference): string {
  const mcp = mcpSourceDisplay(source);
  if (mcp) {
    const destination = markdownLinkDestination(mcp.href ?? "");
    return destination
      ? `[${escapeLinkText(mcp.label)}](${destination}) (MCP: ${literalMarkdown(mcp.serverName)})`
      : literalMarkdown(mcp.label);
  }
  const caption = mcpSourceCaption(source);
  if (caption !== undefined) return literalMarkdown(caption);
  if (source.kind !== "web" && isAttachedFilePath(source.path)) {
    return literalMarkdown(formatCitation(attachedDisplaySource(source)).label);
  }
  const label = escapeLinkText(formatCitation(source).label);
  const target = citationTarget(source);
  const destination =
    source.kind === "web" ? markdownLinkDestination(target) : vaultLinkDestination(target);
  return destination ? `[${label}](${destination})` : label;
}

/**
 * Link destination for a vault path. Spaces and parentheses are ordinary in
 * note and PDF names, so such a path is wrapped in angle brackets instead of
 * being percent-encoded, which Obsidian would not resolve.
 */
function vaultLinkDestination(target: string): string | undefined {
  if (/[<>\r\n]/.test(target)) return undefined;
  return /[\s()\\]/.test(target) ? `<${target}>` : target;
}

/** Renders a cited page that produced no evidence; a URL that cannot be a safe
 * link destination degrades to plain text. */
function webReferenceLink(reference: AnswerWebReference): string {
  const destination = markdownLinkDestination(reference.url);
  const label = escapeLinkText(reference.url);
  return destination ? `[${label}](${destination})` : label;
}

function dedupeCitations(citations: Citation[]): Citation[] {
  const seen = new Set<string>();
  const deduped: Citation[] = [];

  for (const citation of citations) {
    const key = citationKey(citation);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduped.push(citation);
  }

  return deduped;
}

/**
 * Distinct revisions of one source stay separate entries, while several chunks
 * of the same unbound source collapse into one numbered citation.
 */
function citationKey(citation: Citation): string {
  if (/^source-\d+:revision-\d+$/u.test(citation.id)) return citation.id;
  switch (citation.source.kind) {
    case "markdown":
      return [
        "markdown",
        citation.source.path,
        citation.source.blockId ?? "",
        citation.source.headingPath.join("/"),
      ].join(":");
    case "pdf":
      return ["pdf", citation.source.path, citation.source.pageNumber].join(":");
    case "document":
      return ["document", citation.source.path, citation.source.format].join(":");
    case "web":
      return ["web", citation.source.url].join(":");
  }
}

function followUpsMarkdown(questions: readonly string[]): string {
  if (questions.length === 0) {
    return "No follow-up questions.";
  }

  return questions.map((question, index) => `${index + 1}. ${question}`).join("\n");
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}
