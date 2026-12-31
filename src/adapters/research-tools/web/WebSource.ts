import type { ChatWebChunking } from "@adapters/chat-web";
import { Tool } from "@core/agent";
import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";
import type { ResearchModeWebParameters } from "@core/research";
import type {
  ChatWebPages,
  PageExtractor,
  SearchProvider,
  WebPageReader,
} from "@application/ports";
import { DataSource, DataSourceDescriptor } from "@application/sources";
import { EvidenceRegistry } from "@application/sources";
import { WebSearchResearchTool } from "./WebSearchResearchTool";
import { WebFetchResearchTool } from "./WebFetchResearchTool";
import { WebFetchUrlTool } from "./WebFetchUrlTool";
import { WebFetchSectionTool } from "./WebFetchSectionTool";
import { LoadWebPagesTool } from "./LoadWebPagesTool";
import { PageQuestionReader } from "./PageQuestionReader";
import { WebPageMetadataTool } from "./WebPageMetadataTool";
import { PageLinksTool } from "./PageLinksTool";
import { FindInPagesTool, ReadPageRangeTool } from "./PageSearchTools";
import { AnswerArtifactRegistry } from "../media/AnswerArtifactRegistry";
import type { PdfPageDeliveryDeps } from "../media/pdfPageListing";
import type { PdfFetchPolicy } from "./pdfFetchOptions";

export interface WebSourceOptions {
  provider: SearchProvider | WebPageReader;
  evidence: EvidenceRegistry;
  artifacts?: AnswerArtifactRegistry;
  webPages?: ChatWebPages;
  pdfPages?: PdfPageDeliveryDeps;
  pdfFetch?: PdfFetchPolicy;
  pageChunking?: () => ChatWebChunking | null;
  pageExtractor?: PageExtractor;
  pageQuestion?: string;
  pageHosts?: readonly string[];
  available?: boolean;
  maxCallChars?: number;
  maxBatchChars?: number;

  web?: ResearchModeWebParameters;

  onSourceSelection?: (diagnostics: WebSourceSelectionDiagnostics) => void;
}

export class WebSource implements DataSource {
  readonly descriptor: DataSourceDescriptor;
  private readonly provider: SearchProvider | WebPageReader;
  private readonly evidence: EvidenceRegistry;
  private readonly artifacts?: AnswerArtifactRegistry;
  private readonly webPages?: ChatWebPages;
  private readonly pdfPages?: PdfPageDeliveryDeps;
  private readonly pdfFetch?: PdfFetchPolicy;
  private readonly pageChunking?: () => ChatWebChunking | null;
  private readonly pageExtractor?: PageExtractor;
  private readonly pageQuestion?: string;
  private readonly pageHosts?: readonly string[];
  private readonly maxCallChars?: number;
  private readonly maxBatchChars?: number;
  private readonly web?: ResearchModeWebParameters;
  private readonly onSourceSelection?: (diagnostics: WebSourceSelectionDiagnostics) => void;

  constructor(options: WebSourceOptions) {
    this.provider = options.provider;
    this.evidence = options.evidence;
    this.artifacts = options.artifacts;
    this.webPages = options.webPages;
    this.pdfPages = options.pdfPages;
    this.pdfFetch = options.pdfFetch;
    this.pageChunking = options.pageChunking;
    this.pageExtractor = options.pageExtractor;
    this.pageQuestion = options.pageQuestion;
    this.pageHosts = options.pageHosts;
    this.maxCallChars = options.maxCallChars;
    this.maxBatchChars = options.maxBatchChars;
    this.web = options.web;
    this.onSourceSelection = options.onSourceSelection;
    this.descriptor = {
      id: "web",
      kind: "web",
      title: "Web research",
      available: options.available ?? true,
    };
  }

  tools(): Tool[] {
    const deps = {
      provider: this.provider,
      evidence: this.evidence,
      ...(this.artifacts ? { artifacts: this.artifacts } : {}),
      ...(this.webPages ? { webPages: this.webPages } : {}),
      ...(this.pdfPages ? { pdfPages: this.pdfPages } : {}),
      ...(this.pdfFetch ? { pdfFetch: this.pdfFetch } : {}),
      ...(this.pageHosts ? { pageHosts: this.pageHosts } : {}),
      ...(this.maxCallChars !== undefined ? { maxCallChars: this.maxCallChars } : {}),
      ...(this.maxBatchChars !== undefined ? { maxBatchChars: this.maxBatchChars } : {}),
      ...(this.web ? { web: this.web } : {}),
      ...(this.onSourceSelection ? { onSourceSelection: this.onSourceSelection } : {}),
    };
    const tools: Tool[] = [];
    if ("search" in this.provider) {
      tools.push(new WebSearchResearchTool({ ...deps, provider: this.provider }));
    }
    if (this.provider.fetchPage) {
      if (this.webPages && !this.webPages.direct) {
        const chunking = this.pageChunking ? { chunking: this.pageChunking } : {};
        const reader = new PageQuestionReader(this.pageExtractor, this.pageQuestion);
        tools.push(new LoadWebPagesTool({ ...deps, ...chunking, reader, webPages: this.webPages }));
      } else {
        tools.push(
          new WebFetchResearchTool(deps),
          new WebFetchUrlTool(deps),
          new WebFetchSectionTool(deps),
        );
      }
      tools.push(new PageLinksTool(deps));
    }
    if (this.webPages?.direct) {
      const pageSearch = {
        evidence: this.evidence,
        webPages: this.webPages,
        hosts: this.pageHosts,
        ...(this.artifacts ? { artifacts: this.artifacts } : {}),
        ...(this.pdfPages ? { pdfPages: this.pdfPages } : {}),
      };
      tools.push(new FindInPagesTool(pageSearch), new ReadPageRangeTool(pageSearch));
    }
    if (this.provider.fetchMetadata) {
      tools.push(new WebPageMetadataTool({ provider: this.provider }));
    }
    return tools;
  }
}
