import type { ResearchBranch } from "./branchTypes";

export interface ReportRemark {
  remarkId: string;
  section: number;
  quote: string | null;
  problem: string;
  needs: "rewrite" | "research";
  title: string;
  task: string;
}

export interface ProposedFix {
  remarkId: string;
  branch: ResearchBranch;
  needsApproval: boolean;
}

export interface ReportReviewRound {
  remarks: readonly ReportRemark[];
  revised: boolean;
  branches?: readonly string[];
  proposal?: readonly ProposedFix[];
  declined?: true;
}

export interface ResearchReportReview {
  draft: string;
  concise: boolean;
  cut: boolean;
  rounds: readonly ReportReviewRound[];
  asked?: number;
  done: boolean;
}
