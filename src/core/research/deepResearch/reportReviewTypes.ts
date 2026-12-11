export interface ReportRemark {
  remarkId: string;
  section: number;
  quote: string | null;
  problem: string;
  needs: "rewrite" | "research";
  title: string;
  task: string;
}

export interface ReportReviewRound {
  remarks: readonly ReportRemark[];
  revised: boolean;
  branches?: readonly string[];
}

export interface ResearchReportReview {
  draft: string;
  concise: boolean;
  cut: boolean;
  rounds: readonly ReportReviewRound[];
  done: boolean;
}
