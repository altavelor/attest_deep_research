import { Tool } from "@core/agent";
import { DataSource, DataSourceDescriptor } from "@application/sources";
import { IndexResearchTool } from "./IndexResearchTool";
import { INDEX_INVENTORY_TOOLS } from "./IndexInventoryTools";
import { CheckUrlsTool, ListIndexUrlsTool } from "./IndexUrlTools";
import { EvidenceRegistry } from "@application/sources";
import { ResearchRetriever, UrlStatusChecker } from "@application/contracts";
import { FIND_IN_INDEX_TOOL, READ_INDEX_CHUNK_TOOL, READ_INDEX_SECTION_TOOL } from "@core/agent";
import type { PageSearchDeps } from "../web/recordPagePassages";
import { citingFinder, citingReader } from "./citingReaders";
import { forPages, reachesPages, vaultOnly } from "./pageTools";

export interface RagSourceOptions {
  retriever: ResearchRetriever;
  urlStatusChecker?: UrlStatusChecker;
  indexSourcePaths?: readonly string[];
  evidence: EvidenceRegistry;
  available?: boolean;
  pages?: PageSearchDeps & { withVault: boolean };
}

export class RagSource implements DataSource {
  readonly descriptor: DataSourceDescriptor;
  private readonly retriever: ResearchRetriever;
  private readonly urlStatusChecker?: UrlStatusChecker;
  private readonly indexSourcePaths: readonly string[];
  private readonly evidence: EvidenceRegistry;
  private readonly pages?: RagSourceOptions["pages"];

  constructor(options: RagSourceOptions) {
    this.retriever = options.retriever;
    this.urlStatusChecker = options.urlStatusChecker;
    this.indexSourcePaths = options.indexSourcePaths ?? [];
    this.evidence = options.evidence;
    this.pages = options.pages;
    this.descriptor = {
      id: "rag",
      kind: "rag",
      title: "Vault retrieval",
      available: options.available ?? true,
    };
  }

  tools(): Tool[] {
    const { retriever, evidence, pages } = this;
    const tools: Tool[] = [
      new IndexResearchTool({ retriever, evidence, ...(pages ? { pages } : {}) }),
      ...INDEX_INVENTORY_TOOLS.map((InventoryTool) => new InventoryTool(retriever)),
      new ListIndexUrlsTool(retriever, { allowedSourcePaths: this.indexSourcePaths }),
      ...(this.urlStatusChecker ? [new CheckUrlsTool(this.urlStatusChecker)] : []),
    ].map((tool) => this.citing(tool));
    if (!pages) return tools;
    const scope = pages.withVault ? "vault-and-pages" : "pages";
    return tools.flatMap((tool) => {
      if (reachesPages(tool)) return [forPages(tool, scope)];
      return pages.withVault ? [vaultOnly(tool)] : [];
    });
  }

  private citing(tool: Tool): Tool {
    const { name } = tool.definition.function;
    if (name === READ_INDEX_CHUNK_TOOL || name === READ_INDEX_SECTION_TOOL) {
      return citingReader(tool, {
        evidence: this.evidence,
        ...(this.pages ? { pages: this.pages } : {}),
      });
    }
    return name === FIND_IN_INDEX_TOOL && this.pages ? citingFinder(tool, this.pages) : tool;
  }
}
