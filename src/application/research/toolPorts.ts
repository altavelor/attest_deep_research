import type { McpTurnToolset } from "@application/ports/mcp";
import type { SearchProvider, WebPageReader } from "@application/ports/web";
import type { ChatWebPages } from "@application/ports/chatWebPages";
import type { PageExtractor } from "@application/ports/pageExtractor";
import type {
  DocumentImageLookup,
  FigureRegistry,
  ImageSearchRegistry,
  PdfPageServices,
  PictureLoader,
  PictureServices,
} from "@application/ports/images";
import type { ImageDeliveryQueue } from "./ImageDeliveryQueue";
import type { ImageCandidate } from "@core/media";
import type { VaultWriter } from "@application/ports/vault";
import type { SubAgentDelegator, SubAgentParentRun } from "@application/ports/subAgent";
import type { MapSourcesRunContext } from "@application/ports/mapSources";
import type { ChatModelProvider, PageToolSet } from "@core/agent";
import type { ChatToolCall, ChatToolDefinition } from "@core/agent";
import type { Citation } from "@core/model";
import type { ResearchEvidenceSnapshot } from "@application/sources/evidence";
import type { ResearchRetriever } from "@application/contracts/research";
import type { UrlStatusChecker } from "@application/contracts/research";
import type { AgentLoopOptions, AgentLoopEvent, AgentLoopResult } from "@core/agent";
import type { ToolManager } from "@application/tools/ToolManager";
import type { ResearchSearchMode } from "@application/contracts/research";
import type { ResearchModeWebParameters } from "@core/research";
import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";

export interface ResearchToolAvailability {
  searchMode: ResearchSearchMode;
  noteAccess: boolean;
  activeFileAccess: boolean;
  retrieverAvailable: boolean;
  webProviderAvailable: boolean;
  noteMutationAccess: boolean;
}

export interface NoteToolAvailability {
  noteAccess: boolean;
  activeFileAccess: boolean;
  noteMutationAccess: boolean;
}

export interface NoteToolExecution {
  ok: boolean;
  result: string;
  diagnostic?: Record<string, unknown>;
  images?: ImageCandidate[];
}

export interface NoteToolService {
  setCitationProvider(provider: () => readonly Citation[]): void;
  definitions(): ChatToolDefinition[];
  mutationEnabled(): boolean;
  execute(toolCall: ChatToolCall): Promise<NoteToolExecution>;
}

export interface EvidenceSnapshotProvider {
  snapshot(): ResearchEvidenceSnapshot;
  resolveWebResult?(resultId: string): { canonicalUrl: string } | undefined;
  importRegisteredSnapshot?(snapshot: ResearchEvidenceSnapshot): void;
}

export interface ResearchToolsetOptions {
  availability: ResearchToolAvailability;
  mcp?: McpTurnToolset;
  mcpEvidence?: boolean;
  noteTools?: NoteToolService;
  retriever?: ResearchRetriever;
  urlStatusChecker?: UrlStatusChecker;
  indexSourcePaths?: readonly string[];
  searchProvider?: SearchProvider;
  webPageReader?: WebPageReader;

  webPages?: ChatWebPages;
  pageExtractor?: PageExtractor;
  pageQuestion?: string;
  pageHosts?: readonly string[];
  pageToolSet?: PageToolSet;
  maxResultChars?: number;

  web?: ResearchModeWebParameters;

  onWebSourceSelection?: (diagnostics: WebSourceSelectionDiagnostics) => void;

  subAgentDelegator?: SubAgentDelegator;

  subAgentParent?: SubAgentParentRun;

  subAgentMapSources?: MapSourcesRunContext;

  vaultWriter?: VaultWriter;

  downloadFolder?: string;

  answerMedia?: boolean;

  imageSearch?: ImageSearchRegistry;

  documentImages?: DocumentImageLookup;

  images?: PictureServices & { queue: ImageDeliveryQueue };

  imageCopyLoader?: PictureLoader;

  pdfPages?: PdfPageServices;

  pdfResponseBytes?: number;
}

export type { ArtifactSnapshotProvider } from "@application/ports/images";

export interface ResearchToolset {
  evidence: EvidenceSnapshotProvider;
  artifacts: FigureRegistry;
  tools: ToolManager;
  sources: unknown;
}

export type ResearchToolsetFactory = (options: ResearchToolsetOptions) => ResearchToolset;

export type ToolLoopEvent = AgentLoopEvent;
export type ToolLoopResult = AgentLoopResult;
export interface ToolLoopRunnerOptions extends Omit<AgentLoopOptions, "modelRound" | "labeler"> {
  chatModel: ChatModelProvider;
  modelRound?: AgentLoopOptions["modelRound"];
}
export type ToolLoopRunner = (options: ToolLoopRunnerOptions) => Promise<ToolLoopResult>;
