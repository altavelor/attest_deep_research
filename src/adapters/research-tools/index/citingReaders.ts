import { stableId } from "@adapters/extractors/common";
import { PAGE_UNAVAILABLE, sectionCursor } from "@adapters/chat-web";
import type { FindInIndexMatch, IndexChunkReadResult } from "@application/ports";
import type { EvidenceRegistry } from "@application/sources";
import { toolFailure, type Tool, type ToolContext } from "@core/agent";
import type { WebSourceReference } from "@core/model";
import { frameMcpTextIf, isMcpSource } from "@core/retrieval";
import {
  citePagePassages,
  type PageSearchDeps,
  type PassageRefusal,
} from "../web/recordPagePassages";
import { webPageCancelledFailure } from "../web/loadRegisteredWebPage";
import { passageImages, type PassageSpan } from "../web/pageSearchImages";
import { pdfListingOfPassages } from "../web/pagePdfListing";
import { listPdfPages, type PdfPageListingDeps } from "../media/pdfPageListing";
import { decorateTool } from "./decorateTool";
import {
  listedImages,
  vaultFragmentImages,
  vaultSpanOf,
  type VaultImageDeps,
  type VaultSpan,
} from "./vaultImages";

type ReadChunk = IndexChunkReadResult["chunks"][number];
type PageMatch = FindInIndexMatch &
  Required<Pick<FindInIndexMatch, "passage">> & {
    source: Extract<FindInIndexMatch["source"], { kind: "web" }>;
  };

function isPageMatch(match: FindInIndexMatch): match is PageMatch {
  return match.passage !== undefined && match.source.kind === "web";
}

/** Names a page source for the model, without the internal address of text an MCP server supplied. */
function shownPageSource(source: WebSourceReference, url: string) {
  return { kind: "web", title: source.title, ...(isMcpSource(source) ? {} : { url }) };
}

/** Returns how much of the text around a match has to be recorded for the match to be citable. */
function lengthThroughMatch({ passage, start, end, match, chunkId }: PageMatch): number {
  const fragmentStart = Number(chunkId.slice(chunkId.lastIndexOf("#") + 1));
  return fragmentStart + Math.max(end, start + match.length) - passage.offset;
}

export const PASSAGE_REFUSALS: Readonly<Record<PassageRefusal, string>> = {
  "page-not-in-session": PAGE_UNAVAILABLE,
  "page-changed": "The page changed while it was being read. Read it again.",
  "page-evidence-full":
    "The evidence of this page is full. Cite the passages already read from it.",
  "web-result-capacity": "Too many web results registered for this answer.",
};

export interface ReadingEvidence extends VaultImageDeps {
  evidence: EvidenceRegistry;
  pages?: PageSearchDeps;
  pdfPages?: PdfPageListingDeps;
}

interface CitedItems {
  items: object[];
  refused: Array<{ chunkId: string; reason: PassageRefusal }>;
  spans: PassageSpan[];
  vaultSpans: VaultSpan[];
  resume?: string;
}

function isCancelled(pages: PageSearchDeps | undefined, context: ToolContext): boolean {
  return pages !== undefined && (pages.webPages.background.aborted || context.signal.aborted);
}

/** Makes read fragments citable: a vault one as an index chunk, a page one as a web passage. */
async function citeChunks(
  deps: ReadingEvidence,
  chunks: readonly ReadChunk[],
  tool: string,
  context: ToolContext,
): Promise<CitedItems> {
  const cited: CitedItems = { items: [], refused: [], spans: [], vaultSpans: [] };
  for (const { contentHash, page, source, ...chunk } of chunks) {
    if (!page || source.kind !== "web" || !deps.pages) {
      const evidenceId = deps.evidence.registerIndexChunk(
        {
          id: chunk.chunkId,
          source,
          text: chunk.text,
          contentHash: contentHash ?? stableId(chunk.text),
          score: 1,
        },
        { callId: context.callId, query: tool },
      );
      const span = vaultSpanOf(source, chunk.truncated ? chunk.text.length : undefined);
      if (span) cited.vaultSpans.push(span);
      cited.items.push({ ...chunk, source, evidenceId });
      continue;
    }
    const { spans, own, cursorTag, offset, ...position } = page;
    const [passage] = await citePagePassages(
      deps.pages,
      [{ evidenceId: source.id, offset, text: chunk.text, ...(own ? { preferred: own } : {}) }],
      { callId: context.callId, query: tool, signal: context.signal },
    );
    if ("refused" in passage) {
      cited.refused.push({ chunkId: chunk.chunkId, reason: passage.refused });
      continue;
    }
    const end = passage.offset + passage.text.length;
    const held = spans.filter((span) => span.end > passage.offset && span.start < end);
    cited.spans.push({
      evidenceId: source.id,
      offset: passage.offset,
      length: passage.text.length,
    });
    const cut = passage.text.length < chunk.text.length;
    if (cut && cursorTag) cited.resume = sectionCursor(end, cursorTag);
    cited.items.push({
      ...chunk,
      ...position,
      chunkIndex: passage.preferred ? position.ordinal : held[0]?.ordinal,
      lastChunkIndex: passage.preferred ? position.ordinal : held.at(-1)?.ordinal,
      evidenceId: passage.evidenceId,
      resultId: passage.resultId,
      text: frameMcpTextIf(isMcpSource(source), passage.text),
      truncated: chunk.truncated || cut,
      source: shownPageSource(source, source.url),
    });
  }
  return cited;
}

function refusedOutright({ items, refused }: CitedItems) {
  const [first] = refused;
  return items.length === 0 && first
    ? toolFailure(first.reason, PASSAGE_REFUSALS[first.reason])
    : undefined;
}

/** Lists the unreadable pages of the first PDF among the chunks read, up to the last page read. */
async function readPdfPages(
  deps: PdfPageListingDeps | undefined,
  chunks: readonly ReadChunk[],
  context: ToolContext,
): Promise<Awaited<ReturnType<typeof listPdfPages>>> {
  if (!deps) return {};
  let path: string | undefined;
  let last = 0;
  for (const { source } of chunks) {
    if (source.kind !== "pdf" || (path !== undefined && source.path !== path)) continue;
    path = source.path;
    last = Math.max(last, source.pageNumber);
  }
  return path === undefined ? {} : listPdfPages(deps, path, last, context.signal);
}

/** Registers as evidence the text a fragment or section read returns. */
export function citingReader(tool: Tool, deps: ReadingEvidence): Tool {
  const name = tool.definition.function.name;
  return decorateTool(tool, {
    execute: async (input, context) => {
      const result = await tool.execute(input, context);
      if (!result.ok) return result;
      const value = result.value as {
        chunks?: ReadChunk[];
        section?: { chunks: ReadChunk[]; nextCursor?: string } | null;
      };
      const chunks = value.chunks ?? value.section?.chunks;
      if (!chunks) return result;
      const cited = await citeChunks(deps, chunks, name, context);
      if (isCancelled(deps.pages, context)) return webPageCancelledFailure();
      const failure = refusedOutright(cited);
      if (failure) return failure;
      const read = {
        chunks: cited.items,
        ...(cited.refused.length ? { refused: cited.refused } : {}),
      };
      const images = listedImages(
        (await passageImages(deps.pages, cited.spans)).images,
        await vaultFragmentImages(deps, cited.vaultSpans),
      );
      const vaultPdf = await readPdfPages(deps.pdfPages, chunks, context);
      const pdf =
        Object.keys(vaultPdf).length > 0
          ? vaultPdf
          : deps.pages
            ? await pdfListingOfPassages(deps.pages, cited.spans, context.signal)
            : {};
      if (!value.section) return { ok: true, value: { ...value, ...read, ...images, ...pdf } };
      const resume = cited.resume ? { nextCursor: cited.resume } : {};
      return {
        ok: true,
        value: { ...value, ...images, ...pdf, section: { ...value.section, ...read, ...resume } },
      };
    },
  });
}

/** Registers as evidence the text around the matches found in web pages. */
export function citingFinder(tool: Tool, pages: PageSearchDeps): Tool {
  return decorateTool(tool, {
    execute: async (input, context) => {
      const result = await tool.execute(input, context);
      if (!result.ok) return result;
      const value = result.value as { items?: FindInIndexMatch[] };
      if (!value.items) return result;
      const found = value.items.flatMap((item) =>
        isPageMatch(item)
          ? [
              {
                evidenceId: item.source.id,
                ...item.passage,
                required: lengthThroughMatch(item),
              },
            ]
          : [],
      );
      const cited = await citePagePassages(pages, found, {
        callId: context.callId,
        query: tool.definition.function.name,
        signal: context.signal,
      });
      if (isCancelled(pages, context)) return webPageCancelledFailure();
      const items: object[] = [];
      const refused: CitedItems["refused"] = [];
      const spans: PassageSpan[] = [];
      const outcomes = cited.values();
      for (const item of value.items) {
        if (!isPageMatch(item)) {
          items.push(item);
          continue;
        }
        const passage = outcomes.next().value!;
        if ("refused" in passage) {
          refused.push({ chunkId: item.chunkId, reason: passage.refused });
          continue;
        }
        spans.push({
          evidenceId: item.source.id,
          offset: passage.offset,
          length: passage.text.length,
        });
        const { passage: _read, source, ...match } = item;
        const fromMcp = isMcpSource(source);
        items.push({
          ...match,
          match: frameMcpTextIf(fromMcp, match.match),
          context: frameMcpTextIf(fromMcp, passage.text.replace(/\s+/g, " ").trim()),
          evidenceId: passage.evidenceId,
          resultId: passage.resultId,
          source: shownPageSource(source, passage.url),
        });
      }
      return {
        ok: true,
        value: {
          ...value,
          items,
          ...(refused.length ? { refused } : {}),
          ...(await passageImages(pages, spans)),
        },
      };
    },
  });
}
