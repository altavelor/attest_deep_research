import type { BranchClaim } from "./branchClaims";
import type { ResearchReportReview } from "./reportReviewTypes";
import type {
  ResearchCycle,
  ResearchHypothesis,
  ResearchNote,
  ResearchObservation,
  ResearchTest,
} from "./discoveryTypes";

export type ResearchPhase =
  | "planning"
  | "awaiting-approval"
  | "gathering"
  | "verifying"
  | "synthesizing"
  | "awaiting-clarification"
  | "discovering"
  | "awaiting-observation"
  | "reviewing"
  | "completed"
  | "failed"
  | "cancelled";

export type ResearchPreset = "conservative" | "balanced" | "thorough";

export interface ResearchLimits {
  branches: number;
  childSessions: number;
  attemptsPerBranch: number;
  attemptsTotal: number;
  modelRoundsPerAttempt: number;
  modelRoundsTotal: number;
  finalizationReserveRounds: number;
  searchesTotal: number;
  evidenceItemsTotal: number;
  researchCycles: number;
  verificationFollowUps: number;
  activeExecutionMs: number;
}

export interface PendingDecision {
  decisionId: string;
  kind: "plan" | "clarification" | "observation" | "stale-plan" | "plan-review";
  artifactRevision: number;
  subjectId?: string;
}

export type ResearchRuleCode =
  | "research-stale-decision"
  | "research-invalid-decision"
  | "research-generation-limit"
  | "research-invalid-plan";

export type ResearchTransition =
  { ok: true; state: ResearchState } | { ok: false; code: ResearchRuleCode; message: string };

export interface ResearchDecision {
  researchId: string;
  decisionId: string;
  expectedRevision: number;
  payload: unknown;
}

export type ResearchTurnInput =
  | { type: "start" }
  | { type: "decision"; decision: ResearchDecision }
  | { type: "continue"; researchId: string }
  | { type: "cancel"; researchId: string }
  | { type: "report"; researchId: string };

export type ResearchSourceScope = "indexOnly" | "webOnly" | "indexAndWeb";

export interface ResearchBranch {
  branchId: string;
  title: string;
  task: string;
  expectedOutput: string;
  priority: "required" | "optional";
  enabled: boolean;
  objectives: readonly string[];
  sourceScope: ResearchSourceScope;
  dependsOn: readonly string[];
  handoffFrom?: readonly string[];
  origin?: "review";
  reviewRound?: number;
}

export interface ResearchPlan {
  planId: string;
  revision: number;
  objectives: readonly string[];
  reportOutline: readonly string[];
  branches: readonly ResearchBranch[];
  knownOmissions: readonly string[];
  preset: ResearchPreset;
  limits: ResearchLimits;
  generationsUsed: number;
  approvedAt: string | null;
}

export interface ResearchState {
  schema: number;
  researchId: string;
  revision: number;
  question: string;
  phase: ResearchPhase;
  pending: PendingDecision | null;
  plan: ResearchPlan | null;
  terminalReason: string | null;
  createdAt: string;
  updatedAt: string;
  budget: ResearchBudgetState | null;
  executions: readonly BranchExecution[];
  sessionByBranch: Readonly<Record<string, string>>;
  report: ResearchReport | null;
  brief: ResearchBrief | null;
  verification: ResearchVerification | null;
  discovery: ResearchDiscovery | null;
  language?: string;
  review?: ResearchPlanReview | null;
  reportReview?: ResearchReportReview | null;
}

export interface ResearchPlanReview {
  reviewedLevel: number;
  rounds: number;
  proposal: PlanProposal | null;
}

export interface ProposalEvidence {
  branchId: string;
  claim: string;
  quote: string;
  citationTokens: readonly string[];
  sites: readonly string[];
}

export interface ProposedStep {
  branch: ResearchBranch;
  reason: string;
  evidence: ProposalEvidence;
  mayCarryNotes: boolean;
}

export interface ProposedCancel {
  branchId: string;
  reason: string;
}

export interface PlanProposal {
  add: readonly ProposedStep[];
  cancel: readonly ProposedCancel[];
}

export interface PlanReviewChoice {
  add: readonly string[];
  cancel: readonly string[];
}

export interface ClarificationQuestion {
  questionId: string;
  prompt: string;
  suggestions: readonly string[];
}

export interface ResearchBrief {
  questions: readonly ClarificationQuestion[];
  answers: Readonly<Record<string, string>>;
  assumptions: readonly string[];
}

export type ClarificationDecisionPayload =
  | { action: "answer"; answers: Readonly<Record<string, string>> }
  | { action: "assume" }
  | { action: "reply"; text: string };

export interface ResearchClaim {
  claimId: string;
  workId: string;
  branchId: string;
  objective: string | null;
  text: string;
  citationTokens: readonly string[];
  kind?: "hypothesis";
}

export type ClaimVerdict = "supported" | "unsupported" | "conflicted" | "unresolved";

export interface ClaimAssessment {
  claimId: string;
  verdict: ClaimVerdict;
  quote: string | null;
  contradictingTokens: readonly string[];
  independenceGroups: readonly string[];
}

export interface ObjectiveCoverage {
  objective: string;
  covered: boolean;
}

export interface VerificationSummary {
  claims: readonly ResearchClaim[];
  assessments: readonly ClaimAssessment[];
  coverage: readonly ObjectiveCoverage[];
  followUps: readonly ResearchWork[];
}

export interface ResearchVerification {
  claims: readonly ResearchClaim[];
  assessments: readonly ClaimAssessment[];
  coverage: readonly ObjectiveCoverage[];
  verifiedWorks: readonly string[];
  followUps: readonly BranchExecution[];
  followUpsUsed: number;
}

export interface ReportVerificationCounts {
  supported: number;
  conflicted: number;
  unsupported: number;
  unresolved: number;
  uncoveredObjectives: readonly string[];
  coveredObjectives?: number;
}

export type BudgetDimension = "branchAttempts" | "modelRounds" | "searches" | "evidenceItems";

export interface ResearchBudgetState {
  consumed: Readonly<Record<BudgetDimension, number>>;
  attemptsByBranch: Readonly<Record<string, number>>;
  activeMs: number;
  openAllocations: readonly BranchAllocation[];
  closed: { reason: "exhausted" | "time" | "user"; dimension: string | null } | null;
  reserveUsed?: { searches: number; modelRounds: number };
  diagnostics: {
    inputTokens: number | null;
    outputTokens: number | null;
    fetches: number;
    sources?: number;
  };
}

export interface BranchAllocation {
  workId: string;
  branchId: string;
  attempt: number;
  modelRounds: number;
  searches: number;
  reserved?: true;
}

export interface PriorCitation {
  token: string;
  quote: string | null;
}

export interface ResearchWork {
  workId: string;
  branchId: string;
  cycle: number;
  kind: "gather" | "follow-up" | "test";
  task: string;
  priorCitations?: Readonly<Record<string, PriorCitation>>;
}

export type BranchExecutionState =
  "pending" | "running" | "completed" | "failed" | "skipped" | "blocked";

export interface BranchExecution {
  workId: string;
  branchId: string;
  state: BranchExecutionState;
  path: "main" | "sub-agent" | null;
  attempts: number;
  finding: BranchFinding | null;
  terminalReason: string | null;
  runRef?: BranchRunRef;
}

export interface BranchRunRef {
  sessionId: string;
  runId: string;
  resultRevision: number;
}

export interface BranchFinding {
  text: string;
  citationTokens: readonly string[];
  partial: boolean;
  claims?: readonly BranchClaim[];
  omittedChars?: number;
  omittedClaims?: number;
  unreadSources?: readonly string[];
  citedUnreadSources?: number;
  unreadSourceCount?: number;
  unreadCitedTokens?: readonly string[];
}

export interface ResearchReportScale {
  objectives: number;
  activeMs: number;
  activeLimitMs: number;
}

export interface ResearchReportStats {
  sourcesFound: number;
  sourcesCited: number;
  documentsOpened: number;
  removedCitations: number;
  uncitedBranches: readonly { branchId: string; title: string }[];
}

export interface ResearchMissingBranch {
  branchId: string;
  reason: string;
  title?: string;
}

export interface ResearchReport {
  reportId: string;
  quality: "complete" | "partial";
  markdown: string;
  completedBranches: readonly string[];
  missingBranches: readonly ResearchMissingBranch[];
  stopReason: string;
  createdAt: string;
  verification: ReportVerificationCounts | null;
  scale?: ResearchReportScale;
  stats?: ResearchReportStats;
  summaryFailure?: string;
}

export type ResearchReportSummary = Omit<ResearchReport, "markdown">;

export interface SnapshotBranch {
  branchId: string;
  title: string;
  task: string;
  expectedOutput: string;
  priority: ResearchBranch["priority"];
  enabled: boolean;
  origin?: "review";
  dependsOn: readonly string[];
  handoffFrom: readonly string[];
  state: BranchExecutionState;
  partial: boolean;
  reason: string | null;
  sources: number;
}

export interface ResearchPlanSnapshot {
  revision: number;
  preset: ResearchPreset;
  reportOutline: readonly string[];
  branches: readonly SnapshotBranch[];
  hypotheses: { cycles: number; total: number; supported: number; disconfirmed: number } | null;
}

export interface ResearchHistoryEntry {
  researchId: string;
  question: string;
  phase: ResearchPhase;
  terminalReason: string | null;
  createdAt: string;
  updatedAt: string;
  report: ResearchReportSummary | null;
  plan?: ResearchPlanSnapshot;
}

export interface DeepResearchSection {
  schema: number;
  active: ResearchState | null;
  history: readonly ResearchHistoryEntry[];
}

export type ResearchSectionView =
  | { status: "ready"; active: ResearchState | null; history: readonly ResearchHistoryEntry[] }
  | { status: "unreadable"; reason: string };

export interface ResearchArtifactReference {
  researchId: string;
  artifact: "plan";
  revision: number;
}

export interface PlanBranchEdit {
  branchId: string;
  title?: string;
  task?: string;
  enabled?: boolean;
  priority?: "required" | "optional";
  dependsOn?: readonly string[];
  handoffFrom?: readonly string[];
}

export interface PlanBranchAddition {
  title: string;
  task: string;
  dependsOn?: readonly string[];
  handoffFrom?: readonly string[];
}

export interface PlanEdit {
  branches?: readonly PlanBranchEdit[];
  added?: readonly PlanBranchAddition[];
  removed?: readonly string[];
  order?: readonly (string | number)[];
  knownOmissions?: readonly string[];
}

export type StalePlanDecisionPayload =
  | { action: "continue" }
  | { action: "cancel" }
  | { action: "replan"; preset?: ResearchPreset; instruction?: string | null };

export type PlanDecisionPayload =
  | { action: "approve" }
  | { action: "edit"; edit: PlanEdit }
  | { action: "regenerate"; instruction: string | null; preset?: ResearchPreset };

export type ResearchRuleResult<T> = { ok: true; value: T } | { ok: false; message: string };

export interface ResearchDiscovery {
  hypotheses: readonly ResearchHypothesis[];
  tests: readonly ResearchTest[];
  observations: readonly ResearchObservation[];
  cycles: readonly ResearchCycle[];
  notes: readonly ResearchNote[];
  executions: readonly BranchExecution[];
  omissions: readonly string[];
  observationsSkipped?: boolean;
}
