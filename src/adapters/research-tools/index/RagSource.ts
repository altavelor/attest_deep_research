import { Tool, type PageToolSet } from "@core/agent";
import { PAGE_SET_LIMITS } from "@core/web";
import { DataSource, DataSourceDescriptor } from "@application/sources";
import { IndexResearchTool } from "./IndexResearchTool";
import { INDEX_INVENTORY_TOOLS } from "./IndexInventoryTools";
import { CheckUrlsTool, ListIndexUrlsTool } from "./IndexUrlTools";
import { EvidenceRegistry } from "@application/sources";
import { ResearchRetriever, UrlStatusChecker } from "@application/contracts";
import { FIND_IN_INDEX_TOOL, READ_INDEX_CHUNK_TOOL, READ_INDEX_SECTION_TOOL } from "@core/agent";
import type { PageSearchDeps } from "../web/recordPagePassages";
import { citingFinder, citingReader } from "./citingReaders";
import { forPages, reachesPages, vaultBelowDepth, vaultOnly } from "./pageTools";
import type { VaultImageDeps } from "./vaultImages";
import type { PdfPageListingDeps } from "../media/pdfPageListing";

export interface RagSourceOptions extends VaultImageDeps {
  pdfPages?: PdfPageListingDeps;
  retriever: ResearchRetriever;
  urlStatusChecker?: UrlStatusChecker;
  indexSourcePaths?: readonly string[];
  evidence: EvidenceRegistry;
  available?: boolean;
  pages?: PageSearchDeps & {
    set: PageToolSet;
    vault?: { retriever: ResearchRetriever; ownsPage: (reference: string) => boolean };
  };
}

export class RagSource implements DataSource {
  readonly descriptor: DataSourceDescriptor;
  private readonly retriever: ResearchRetriever;
  private readonly urlStatusChecker?: UrlStatusChecker;
  private readonly indexSourcePaths: readonly string[];
  private readonly evidence: EvidenceRegistry;
  private readonly pages?: RagSourceOptions["pages"];
  private readonly images: VaultImageDeps;
  private readonly pdfPages?: PdfPageListingDeps;

  constructor(options: RagSourceOptions) {
    this.retriever = options.retriever;
    this.urlStatusChecker = options.urlStatusChecker;
    this.indexSourcePaths = options.indexSourcePaths ?? [];
    this.evidence = options.evidence;
    this.pages = options.pages;
    this.pdfPages = options.pdfPages;
    this.images = {
      ...(options.documentImages ? { documentImages: options.documentImages } : {}),
      ...(options.artifacts ? { artifacts: options.artifacts } : {}),
    };
    this.descriptor = {
      id: "rag",
      kind: "rag",
      title: "Vault retrieval",
      available: options.available ?? true,
    };
  }

  tools(): Tool[] {
    const { pages } = this;
    const tools = this.toolsOver(this.retriever, pages);
    if (!pages) return tools;
    const { set, vault } = pages;
    const scope = vault ? "vault-and-pages" : "pages";
    const vaultTools = vault ? this.toolsOver(vault.retriever) : [];
    return tools.flatMap((tool) => {
      if (reachesPages(tool, set)) return [forPages(tool, scope, PAGE_SET_LIMITS[set])];
      if (!vault) return [];
      if (!reachesPages(tool, "full")) return [vaultOnly(tool)];
      const { name } = tool.definition.function;
      const own = vaultTools.find((entry) => entry.definition.function.name === name)!;
      return [vaultBelowDepth(own, vault.ownsPage)];
    });
  }

  private toolsOver(retriever: ResearchRetriever, pages?: RagSourceOptions["pages"]): Tool[] {
    const { evidence } = this;
    const search = pages ? { pages, pageSearchChars: PAGE_SET_LIMITS[pages.set].searchChars } : {};
    return [
      new IndexResearchTool({ retriever, evidence, ...search, ...this.images }),
      ...INDEX_INVENTORY_TOOLS.map((InventoryTool) => new InventoryTool(retriever)),
      new ListIndexUrlsTool(retriever, { allowedSourcePaths: this.indexSourcePaths }),
      ...(this.urlStatusChecker ? [new CheckUrlsTool(this.urlStatusChecker)] : []),
    ].map((tool) => this.citing(tool, pages));
  }

  private citing(tool: Tool, pages: RagSourceOptions["pages"]): Tool {
    const { name } = tool.definition.function;
    if (name === READ_INDEX_CHUNK_TOOL || name === READ_INDEX_SECTION_TOOL) {
      return citingReader(tool, {
        evidence: this.evidence,
        ...(pages ? { pages } : {}),
        ...this.images,
        ...(this.pdfPages ? { pdfPages: this.pdfPages } : {}),
      });
    }
    return name === FIND_IN_INDEX_TOOL && pages ? citingFinder(tool, pages) : tool;
  }
}
