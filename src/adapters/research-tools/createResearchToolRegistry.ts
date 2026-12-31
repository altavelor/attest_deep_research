import { ToolManager } from "@application/tools/ToolManager";
import { ResearchEvidenceRegistry } from "./ResearchEvidenceRegistry";
import {
  ResearchToolAvailability,
  ResearchToolset,
  ResearchToolsetOptions,
} from "@application/research";
import { AttachmentSource, McpResultHandles, McpSource } from "@application/sources";
import { mcpRoleIsSource } from "@core/mcp";
import { NOTE_PERMISSIONS, createNoteTools } from "./note/createNoteTools";
import { RagSource, type RagSourceOptions } from "./index/RagSource";
import { SourceManager } from "@application/sources";
import { WebSource } from "./web/WebSource";
import { McpIndexSource } from "./web/AddToIndexTool";
import { indexMcpResult } from "./web/indexMcpResult";
import { SubAgentSource } from "./sub-agent/SubAgentSource";
import { MapSourcesSource } from "./map-sources/MapSourcesSource";
import { DownloadSource } from "./download/DownloadSource";
import { DOWNLOAD_PERMISSIONS } from "./download/documentDownload";
import { AnswerArtifactRegistry } from "./media/AnswerArtifactRegistry";
import { MediaSource } from "./media/MediaSource";
import type { PdfPageListingDeps } from "./media/pdfPageListing";
import type { PdfFetchPolicy } from "./web/pdfFetchOptions";
import { ScriptSource } from "./script/ScriptSource";
import type { ScriptRunner } from "@application/ports";
import { batchOutputCharsFor, PAGE_SET_LIMITS, searchCallCharsFor } from "@core/web";
import { fetchTransportOrUnavailable } from "@shared";
import { ChatWebPageRetriever, type ChatWebChunking } from "@adapters/chat-web";
import { compositeRetriever } from "@application/research";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";

export interface CreatedResearchToolRegistry extends ResearchToolset {
  evidence: ResearchEvidenceRegistry;
  artifacts: AnswerArtifactRegistry;
  tools: ToolManager;
  sources: SourceManager;
}

export function createResearchToolRegistry(
  options: ResearchToolsetOptions,
  runtime?: {
    fetch?: typeof fetch;
    scriptRunner?: ScriptRunner;
    pageChunking?: () => ChatWebChunking | null;
  },
): CreatedResearchToolRegistry {
  const artifacts = new AnswerArtifactRegistry();
  const answerMedia = options.answerMedia !== false;
  const availability: ResearchToolAvailability = {
    ...options.availability,
    retrieverAvailable: options.availability.retrieverAvailable && options.retriever !== undefined,
    webProviderAvailable:
      options.availability.webProviderAvailable && options.searchProvider !== undefined,
  };

  const vault =
    availability.retrieverAvailable &&
    (availability.searchMode === "indexOnly" || availability.searchMode === "indexAndWeb")
      ? options.retriever
      : undefined;
  const webMode =
    availability.searchMode === "webOnly" || availability.searchMode === "indexAndWeb";
  const searchesWeb = webMode && availability.webProviderAvailable;
  const pageProvider = searchesWeb
    ? options.searchProvider
    : webMode && options.mcp?.sources().some((source) => source.role === "web-search")
      ? options.webPageReader
      : undefined;
  const readsWebPages = searchesWeb || pageProvider?.fetchPage !== undefined;
  const { webPages, pageHosts: hosts } = options;
  const holdsMcpResults =
    webPages !== undefined &&
    options.mcpEvidence === true &&
    !hosts?.length &&
    options.mcp !== undefined &&
    options.mcp.tools.length > 0 &&
    options.mcp.sources().some((source) => mcpRoleIsSource(source.role));
  const indexed =
    webPages && !webPages.direct && (readsWebPages || holdsMcpResults)
      ? { webPages, set: options.pageToolSet ?? "basic" }
      : undefined;
  const limits = indexed && PAGE_SET_LIMITS[indexed.set];
  const evidence = new ResearchEvidenceRegistry({
    directPages: webPages?.direct === true,
    ...(limits
      ? { maxOpenedWebPages: limits.openedPages, maxPageEvidenceChars: limits.evidenceChars }
      : {}),
  });
  const pdfPages: PdfPageListingDeps | undefined =
    answerMedia && options.pdfPages
      ? {
          ...options.pdfPages,
          artifacts,
          run: { registered: new Set<string>(), failed: new Set<string>() },
          ...(options.images
            ? { pictures: { normalizer: options.images.normalizer, queue: options.images.queue } }
            : {}),
        }
      : undefined;
  const pdfFetch: PdfFetchPolicy | undefined = options.pdfResponseBytes
    ? {
        maxBytes: options.pdfResponseBytes,
        acceptNoText: answerMedia && options.images !== undefined,
      }
    : undefined;
  const sources = new SourceManager();
  const permissions = grantedPermissions(availability);

  if (options.noteTools) {
    options.noteTools.setCitationProvider(() => evidence.snapshot().citations);
    sources.register(
      new AttachmentSource({
        tools: createNoteTools(
          options.noteTools,
          evidence,
          answerMedia ? artifacts : undefined,
          pdfPages,
        ),
      }),
    );
  }

  let retriever = vault;
  let pages: RagSourceOptions["pages"];
  if (indexed) {
    const reads = { evidence, webPages: indexed.webPages, ...(hosts ? { hosts } : {}) };
    const pageRetriever = new ChatWebPageRetriever({
      ...reads,
      limits,
      ...(readsWebPages ? {} : { pageFilter: holdsOnlyMcpResults }),
      ...(runtime?.pageChunking ? { chunking: runtime.pageChunking } : {}),
    });
    retriever = compositeRetriever(pageRetriever, vault);
    const ownsPage = (reference: string) => pageRetriever.ownsReference(reference);
    pages = {
      ...reads,
      ...(answerMedia ? { artifacts } : {}),
      ...(pdfPages ? { pdfPages } : {}),
      set: indexed.set,
      ...(vault ? { vault: { retriever: vault, ownsPage } } : {}),
    };
  }

  if (retriever) {
    sources.register(
      new RagSource({
        retriever,
        urlStatusChecker: options.urlStatusChecker,
        indexSourcePaths: options.indexSourcePaths,
        evidence,
        ...(pages ? { pages } : {}),
        ...(pdfPages ? { pdfPages } : {}),
        ...(answerMedia && options.documentImages
          ? { documentImages: options.documentImages, artifacts }
          : {}),
      }),
    );
  }

  if (pageProvider) {
    sources.register(
      new WebSource({
        provider: pageProvider,
        evidence,
        ...(answerMedia ? { artifacts } : {}),
        ...(options.webPages ? { webPages: options.webPages } : {}),
        ...(pdfPages ? { pdfPages } : {}),
        ...(pdfFetch ? { pdfFetch } : {}),
        ...(runtime?.pageChunking ? { pageChunking: runtime.pageChunking } : {}),
        ...(options.pageExtractor ? { pageExtractor: options.pageExtractor } : {}),
        ...(options.pageQuestion ? { pageQuestion: options.pageQuestion } : {}),
        ...(options.pageHosts ? { pageHosts: options.pageHosts } : {}),
        maxCallChars: searchCallCharsFor(options.maxResultChars),
        maxBatchChars: batchOutputCharsFor(options.maxResultChars),
        ...(options.web ? { web: options.web } : {}),
        ...(options.onWebSourceSelection
          ? { onSourceSelection: (selection) => options.onWebSourceSelection?.(selection) }
          : {}),
      }),
    );
  }

  if (
    options.searchProvider?.fetchDocument &&
    options.vaultWriter &&
    availability.webProviderAvailable &&
    (availability.searchMode === "webOnly" || availability.searchMode === "indexAndWeb")
  ) {
    sources.register(
      new DownloadSource({
        provider: options.searchProvider,
        writer: options.vaultWriter,
        defaultFolder: options.downloadFolder ?? "",
        fetchImpl: fetchTransportOrUnavailable(runtime?.fetch),
      }),
    );
  }

  const hasAnyReadSource =
    (options.searchProvider !== undefined && availability.webProviderAvailable) ||
    (options.retriever !== undefined && availability.retrieverAvailable) ||
    (options.noteTools !== undefined && availability.noteAccess);
  if (options.subAgentDelegator && options.subAgentParent && hasAnyReadSource) {
    sources.register(
      new SubAgentSource({
        delegator: options.subAgentDelegator,
        parent: options.subAgentParent,
        evidence,
      }),
    );
  }

  if (
    options.subAgentMapSources &&
    options.subAgentParent &&
    options.retriever &&
    availability.retrieverAvailable &&
    (availability.searchMode === "indexOnly" || availability.searchMode === "indexAndWeb")
  ) {
    sources.register(
      new MapSourcesSource({
        context: options.subAgentMapSources,
        parent: options.subAgentParent,
        retriever: options.retriever,
        evidence,
        ...(options.indexSourcePaths ? { indexPaths: options.indexSourcePaths } : {}),
      }),
    );
  }

  if (answerMedia && hasAnyReadSource) {
    sources.register(
      new MediaSource({
        artifacts,
        ...(options.imageSearch ? { imageSearch: options.imageSearch } : {}),
        ...(options.images
          ? { pictures: { pictures: options.images, addresses: searchesWeb } }
          : {}),
        ...(options.vaultWriter && availability.noteMutationAccess
          ? {
              saveImage: {
                writer: options.vaultWriter,
                loader: options.imageCopyLoader ?? options.images?.loader,
                web: searchesWeb,
              },
            }
          : {}),
      }),
    );
  }

  if (runtime?.scriptRunner) {
    sources.register(new ScriptSource({ runner: runtime.scriptRunner, recorder: evidence }));
  }
  if (options.mcp && options.mcp.tools.length > 0) {
    const addable =
      holdsMcpResults && webPages && (!webPages.direct || !searchesWeb)
        ? { webPages, evidence, handles: new McpResultHandles() }
        : undefined;
    sources.register(
      new McpSource(
        options.mcp,
        options.mcpEvidence ? evidence : undefined,
        addable?.handles,
        addable && {
          direct: addable.webPages.direct === true,
          save: (input, signal) => indexMcpResult(addable, input, signal),
        },
      ),
    );
    if (addable) sources.register(new McpIndexSource(addable, !readsWebPages));
  }

  const tools = new ToolManager([], permissions);
  sources.contributeTools(tools);

  return { evidence, artifacts, tools, sources };
}

function holdsOnlyMcpResults(page: ChatWebPageRecord): boolean {
  return page.mcp !== undefined;
}

/** Map the availability policy onto the opaque permission names tools check. */
function grantedPermissions(availability: ResearchToolAvailability): ReadonlySet<string> {
  const granted = new Set<string>();
  if (availability.noteAccess) granted.add(NOTE_PERMISSIONS.read);
  if (availability.activeFileAccess) granted.add(NOTE_PERMISSIONS.active);
  if (availability.noteMutationAccess) {
    granted.add(NOTE_PERMISSIONS.mutate);
    granted.add(DOWNLOAD_PERMISSIONS.write);
  }
  return granted;
}
