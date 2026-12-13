import {
  MAX_REPORT_DRAFT_CHARS,
  MAX_RESEARCH_HISTORY,
  emptyBudgetState,
  initialPlanReview,
  presetLimits,
  readReportReview,
  validateResearchSection,
} from "@core/research/deepResearch";
import { pendingResearch, researchBranch, researchPlan } from "../support/deepResearch";

const pending = pendingResearch();
const approved = {
  ...pending,
  phase: "gathering",
  pending: null,
  plan: { ...pending.plan!, approvedAt: "2026-01-02T00:00:00.000Z" },
  executions: [
    {
      workId: "w-1",
      branchId: "branch-1",
      state: "completed",
      path: "main",
      attempts: 1,
      finding: { text: "Found", citationTokens: ["s1r1"], partial: false },
      terminalReason: null,
    },
    {
      workId: "w-2",
      branchId: "branch-2",
      state: "running",
      path: "main",
      attempts: 1,
      finding: null,
      terminalReason: null,
    },
  ],
  budget: {
    ...emptyBudgetState(),
    consumed: { branchAttempts: 2, modelRounds: 3, searches: 2, evidenceItems: 1 },
    attemptsByBranch: { "branch-1": 1, "branch-2": 1 },
    openAllocations: [
      { workId: "w-2", branchId: "branch-2", attempt: 1, modelRounds: 12, searches: 10 },
    ],
    diagnostics: { ...emptyBudgetState().diagnostics, sources: 4 },
  },
};
const [done, running] = approved.executions;
const reportStats = {
  sourcesFound: 12,
  sourcesCited: 3,
  documentsOpened: 0,
  removedCitations: 2,
  uncitedBranches: [{ branchId: "branch-1", title: "Currents" }],
};
const ended = {
  researchId: "research-0",
  question: "Q",
  phase: "cancelled",
  terminalReason: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  report: {
    reportId: "report-1",
    quality: "partial",
    completedBranches: ["branch-1"],
    missingBranches: [{ branchId: "branch-2", reason: "Time" }],
    stopReason: "Time",
    createdAt: "2026-01-01T00:00:00.000Z",
    verification: {
      supported: 1,
      conflicted: 0,
      unsupported: 1,
      unresolved: 0,
      uncoveredObjectives: [],
    },
  },
};
const clarifying = {
  ...pending,
  phase: "awaiting-clarification",
  plan: null,
  pending: { decisionId: "decision-c", kind: "clarification", artifactRevision: 1 },
  brief: {
    questions: [{ questionId: "question-1", prompt: "Which tides?", suggestions: ["Ocean"] }],
    answers: {},
    assumptions: ["Ocean tides"],
  },
};
const claim = {
  claimId: "c-w-1-1",
  workId: "w-1",
  branchId: "branch-1",
  objective: "Objective",
  text: "Found",
  citationTokens: ["s1r1"],
};
const verifying = {
  ...approved,
  phase: "verifying",
  executions: [done, { ...running, state: "completed", finding: done!.finding }],
  verification: {
    claims: [claim],
    assessments: [
      {
        claimId: claim.claimId,
        verdict: "supported",
        quote: "Found",
        contradictingTokens: [],
        independenceGroups: ["g-0000abcd"],
      },
    ],
    coverage: [{ objective: "Objective", covered: true }],
    verifiedWorks: ["w-1", "w-2"],
    followUps: [{ ...running, workId: "branch-2-follow-up-1", attempts: 2 }],
    followUpsUsed: 1,
  },
  budget: {
    ...approved.budget,
    consumed: { ...approved.budget.consumed, branchAttempts: 3 },
    attemptsByBranch: { "branch-1": 1, "branch-2": 2 },
    openAllocations: [
      {
        workId: "branch-2-follow-up-1",
        branchId: "branch-2",
        attempt: 2,
        modelRounds: 12,
        searches: 10,
      },
    ],
  },
};

const gathered = [done!, { ...running!, state: "completed", finding: done!.finding }];
const hypothesis = {
  hypothesisId: "h-1",
  revision: 1,
  previousRevision: null,
  branchId: "branch-1",
  claim: "Moon drives tides",
  alternative: "Wind drives tides",
  prediction: "Lunar cycle",
  disconfirmation: "No lunar cycle",
  status: "untested",
  observationIds: [] as string[],
};
const literature = {
  testId: "t-1",
  hypothesisId: "h-1",
  hypothesisRevision: 1,
  kind: "literature-check",
  method: "Check tables",
  status: "proposed",
};
const supplied = {
  ...literature,
  testId: "t-2",
  kind: "supplied-observation",
  status: "awaiting-input",
};
const testWork = {
  ...running!,
  workId: "t-1",
  branchId: "branch-1",
  state: "pending",
  attempts: 0,
};
const sourceObservation = {
  observationId: "o-1",
  testId: "t-1",
  producer: "source",
  citationTokens: ["s1r1"],
  verdict: "supports",
  quote: "Tides follow the moon closely",
  limitations: [],
  observedAt: null,
  receivedAt: "2026-01-02T00:00:00.000Z",
};
const firstCycle = {
  ordinal: 1,
  workIds: ["w-1", "w-2"],
  decision: "continue",
  reason: "Gathered",
};
const proposedDiscovery = {
  hypotheses: [hypothesis],
  tests: [],
  observations: [],
  cycles: [firstCycle],
  notes: [],
  executions: [],
  omissions: [],
};
const discovering = {
  ...approved,
  phase: "discovering",
  executions: gathered,
  budget: { ...approved.budget, openAllocations: [] },
  discovery: proposedDiscovery,
};
const assessedDiscovery = {
  ...proposedDiscovery,
  hypotheses: [{ ...hypothesis, status: "supported", observationIds: ["o-1"] }],
  tests: [{ ...literature, status: "observed" }, supplied],
  observations: [sourceObservation],
  executions: [{ ...testWork, state: "completed", attempts: 1, finding: done!.finding }],
};
const assessedBudget = {
  ...discovering.budget,
  consumed: { ...approved.budget.consumed, branchAttempts: 3 },
  attemptsByBranch: { "branch-1": 1, "branch-2": 1, "t-1": 1 },
};
const retriedBudget = (attempts: number) => ({
  ...assessedBudget,
  consumed: { ...assessedBudget.consumed, branchAttempts: 2 + attempts },
  attemptsByBranch: { ...assessedBudget.attemptsByBranch, "t-1": attempts },
});

const userReport = {
  ...sourceObservation,
  observationId: "o-2",
  testId: "t-2",
  producer: "user",
  citationTokens: [],
  quote: null,
  verdict: "contradicts",
  limitations: ["reported, not independently checked"],
};
const observationPending = {
  decisionId: "decision-o",
  kind: "observation",
  artifactRevision: 1,
  subjectId: "t-2",
};

function discoveryStages(): unknown[] {
  const received = {
    ...assessedDiscovery,
    hypotheses: [{ ...hypothesis, status: "disconfirmed", observationIds: ["o-1", "o-2"] }],
    tests: [
      { ...literature, status: "observed" },
      { ...supplied, status: "observed" },
    ],
    observations: [sourceObservation, userReport],
  };
  const revised = {
    ...received,
    hypotheses: [...received.hypotheses, { ...hypothesis, revision: 2, previousRevision: 1 }],
  };
  const note = {
    sequence: 1,
    cycle: 2,
    attempted: "Checked tables",
    outcome: "Supported",
    citationTokens: ["s1r1"],
    decision: "continue",
    nextAction: "Revise",
  };
  return [
    discovering,
    {
      ...discovering,
      discovery: {
        ...proposedDiscovery,
        tests: [literature, supplied],
        executions: [testWork],
      },
    },
    {
      ...discovering,
      budget: {
        ...retriedBudget(2),
        openAllocations: [
          { workId: "t-1", branchId: "branch-1", attempt: 2, modelRounds: 12, searches: 10 },
        ],
      },
      discovery: {
        ...proposedDiscovery,
        tests: [literature, supplied],
        executions: [{ ...testWork, state: "running", attempts: 2 }],
      },
    },
    ...[1, 2, 3].map((attempts) => ({
      ...discovering,
      budget: retriedBudget(attempts),
      discovery: {
        ...proposedDiscovery,
        tests: [literature, supplied],
        executions: [
          { ...testWork, state: "pending", attempts, terminalReason: "Attempt failed: invalid" },
        ],
      },
    })),
    { ...discovering, budget: assessedBudget, discovery: assessedDiscovery },
    {
      ...discovering,
      phase: "awaiting-observation",
      pending: observationPending,
      budget: assessedBudget,
      discovery: assessedDiscovery,
    },
    { ...discovering, budget: assessedBudget, discovery: received },
    { ...discovering, budget: assessedBudget, discovery: revised },
    {
      ...discovering,
      budget: assessedBudget,
      discovery: {
        ...revised,
        cycles: [
          firstCycle,
          { ordinal: 2, workIds: ["t-1"], decision: "continue", reason: "Revised" },
        ],
        notes: [note],
      },
    },
  ];
}

function discoveryRows(): [string, unknown][] {
  const withDiscovery = (label: string, patch: object): [string, unknown] => [
    label,
    section({
      ...discovering,
      budget: assessedBudget,
      discovery: { ...assessedDiscovery, ...patch },
    }),
  ];
  const heavy = "\u0001".repeat(200);
  return [
    ["discovering without discovery", section({ ...discovering, discovery: null })],
    [
      "awaiting an observation no test needs",
      section({
        ...discovering,
        phase: "awaiting-observation",
        pending: observationPending,
        discovery: proposedDiscovery,
      }),
    ],
    [
      "observation decision without its test",
      section({
        ...discovering,
        phase: "awaiting-observation",
        pending: { ...observationPending, subjectId: undefined },
        budget: assessedBudget,
        discovery: assessedDiscovery,
      }),
    ],
    [
      "observation decision naming another test",
      section({
        ...discovering,
        phase: "awaiting-observation",
        pending: { ...observationPending, subjectId: "t-1" },
        budget: assessedBudget,
        discovery: assessedDiscovery,
      }),
    ],
    [
      "test attempt over its own counter while its branch counts more",
      section({
        ...discovering,
        budget: {
          ...retriedBudget(1),
          consumed: { ...assessedBudget.consumed, branchAttempts: 4 },
          attemptsByBranch: { "branch-1": 2, "branch-2": 1, "t-1": 1 },
        },
        discovery: {
          ...proposedDiscovery,
          tests: [literature, supplied],
          executions: [{ ...testWork, state: "pending", attempts: 2 }],
        },
      }),
    ],
    [
      "test counter over the attempt cap",
      section({
        ...discovering,
        budget: retriedBudget(5),
        discovery: {
          ...proposedDiscovery,
          tests: [literature, supplied],
          executions: [{ ...testWork, state: "pending", attempts: 5 }],
        },
      }),
    ],
    withDiscovery("status its observations do not give", {
      hypotheses: [{ ...hypothesis, status: "disconfirmed", observationIds: ["o-1"] }],
    }),
    withDiscovery("revision without its predecessor", {
      hypotheses: [{ ...hypothesis, revision: 2, previousRevision: 1 }],
      tests: [],
      observations: [],
      executions: [],
    }),
    withDiscovery("hypothesis without an alternative", {
      hypotheses: [
        { ...hypothesis, alternative: "", status: "supported", observationIds: ["o-1"] },
      ],
    }),
    withDiscovery("source observation of a supplied test", {
      observations: [{ ...sourceObservation, testId: "t-2" }],
    }),
    withDiscovery("supporting source observation without a quote", {
      observations: [{ ...sourceObservation, quote: null }],
    }),
    withDiscovery("supporting source observation without a token", {
      observations: [{ ...sourceObservation, citationTokens: [] }],
    }),
    withDiscovery("user observation with tokens", {
      tests: [
        { ...literature, status: "observed" },
        { ...supplied, status: "observed" },
      ],
      observations: [sourceObservation, { ...userReport, citationTokens: ["s1r1"] }],
      hypotheses: [{ ...hypothesis, status: "disconfirmed", observationIds: ["o-1", "o-2"] }],
    }),
    withDiscovery("user observation without its limitation", {
      tests: [
        { ...literature, status: "observed" },
        { ...supplied, status: "observed" },
      ],
      observations: [sourceObservation, { ...userReport, limitations: [] }],
      hypotheses: [{ ...hypothesis, status: "disconfirmed", observationIds: ["o-1", "o-2"] }],
    }),
    withDiscovery("test work reusing a gather work id", {
      executions: [{ ...assessedDiscovery.executions[0], workId: "w-1" }],
    }),
    withDiscovery("non-boolean skipped observations", { observationsSkipped: "yes" }),
    withDiscovery("cycle naming an unknown work", {
      cycles: [{ ...firstCycle, workIds: ["w-9"] }],
    }),
    withDiscovery("notes over fifty", {
      notes: Array.from({ length: 51 }, (_, index) => ({
        sequence: index,
        cycle: 1,
        attempted: "a",
        outcome: "o",
        citationTokens: [],
        decision: "d",
        nextAction: "n",
      })),
    }),
    withDiscovery("discovery over its encoded size", {
      notes: Array.from({ length: 50 }, (_, index) => ({
        sequence: index,
        cycle: 1,
        attempted: heavy.slice(0, 80),
        outcome: heavy.slice(0, 80),
        citationTokens: [],
        decision: heavy.slice(0, 80),
        nextAction: heavy.slice(0, 80),
      })),
      omissions: Array.from({ length: 8 }, () => heavy),
      hypotheses: [
        { ...hypothesis, status: "supported", observationIds: ["o-1"] },
        ...Array.from({ length: 9 }, (_, index) => ({
          ...hypothesis,
          hypothesisId: `h-${index + 2}`,
          claim: heavy,
          alternative: heavy,
          prediction: heavy,
          disconfirmation: heavy,
        })),
      ],
    }),
  ];
}

function tokens(count: number, length: number): string[] {
  return Array.from({ length: count }, (_, index) => `${index}`.padStart(length, "t"));
}

function budgetRows(): [string, unknown][] {
  const budget = approved.budget;
  const withBudget = (label: string, patch: Partial<typeof budget>): [string, unknown] => [
    label,
    section({ ...approved, budget: { ...budget, ...patch } }),
  ];
  return [
    withBudget("fractional active time", { activeMs: 1.5 }),
    withBudget("NaN active time", { activeMs: Number.NaN }),
    withBudget("attempt total off the branch counts", {
      consumed: { ...budget.consumed, branchAttempts: 3 },
    }),
    withBudget("branch count below its execution attempts", {
      attemptsByBranch: { "branch-1": 0, "branch-2": 2 },
    }),
    withBudget("branch count over its cap", {
      consumed: { ...budget.consumed, branchAttempts: 6 },
      attemptsByBranch: { "branch-1": 5, "branch-2": 1 },
    }),
    withBudget("rounds over the limit with the open allocation", {
      consumed: { ...budget.consumed, modelRounds: 270 },
    }),
    withBudget("searches over the limit with the open allocation", {
      consumed: { ...budget.consumed, searches: 95 },
    }),
    withBudget("negative source counter", {
      diagnostics: { ...budget.diagnostics, sources: -1 },
    }),
    withBudget("an allocation mark other than reserved", {
      openAllocations: [{ ...budget.openAllocations[0]!, reserved: false }],
    } as never),
    withBudget("negative use of the reserve", {
      reserveUsed: { searches: -1, modelRounds: 0 },
    } as never),
    withBudget("closure the owner never writes", {
      openAllocations: [],
      closed: { reason: "user", dimension: null },
    }),
  ];
}

function sessionRows(): [string, unknown][] {
  const ref = { sessionId: "session-1", runId: "run-1", resultRevision: 2 };
  const child = { ...done!, path: "sub-agent", runRef: ref };
  const withSessions = (label: string, patch: object): [string, unknown] => [
    label,
    section({ ...approved, sessionByBranch: { "branch-1": "session-1" }, ...patch }),
  ];
  return [
    withSessions("session of an unplanned branch", { sessionByBranch: { x: "session-1" } }),
    withSessions("one session for two branches", {
      sessionByBranch: { "branch-1": "session-1", "branch-2": "session-1" },
    }),
    withSessions("sessions over the ceiling", {
      plan: { ...approved.plan, limits: { ...approved.plan.limits, childSessions: 1 } },
      sessionByBranch: { "branch-1": "session-1", "branch-2": "session-2" },
    }),
    ["session before approval", section({ ...pending, sessionByBranch: { "branch-1": "s-1" } })],
    withSessions("malformed session id", { sessionByBranch: { "branch-1": 7 } }),
    withSessions("run ref on the main path", { executions: [{ ...child, path: "main" }, running] }),
    withSessions("run ref of another session", {
      executions: [{ ...child, runRef: { ...ref, sessionId: "session-2" } }, running],
    }),
    withSessions("malformed run ref", {
      executions: [{ ...child, runRef: { ...ref, resultRevision: -1 } }, running],
    }),
  ];
}

function briefAndVerificationRows(): [string, unknown][] {
  const brief = clarifying.brief;
  const verification = verifying.verification;
  const withVerification = (label: string, patch: object): [string, unknown] => [
    label,
    section({ ...verifying, verification: { ...verification, ...patch } }),
  ];
  return [
    [
      "clarification without questions",
      section({ ...clarifying, brief: { ...brief, questions: [] } }),
    ],
    ["clarification with a plan", section({ ...clarifying, plan: pending.plan })],
    [
      "answer to an unasked question",
      section({ ...pending, brief: { ...brief, answers: { "question-9": "Yes" } } }),
    ],
    [
      "four questions",
      section({
        ...pending,
        brief: {
          ...brief,
          questions: [1, 2, 3, 4].map((n) => ({
            ...brief.questions[0],
            questionId: `question-${n}`,
          })),
        },
      }),
    ],
    ["verification before approval", section({ ...pending, verification })],
    withVerification("claim of an unplanned branch", { claims: [{ ...claim, branchId: "x" }] }),
    withVerification("claim of an unknown kind", { claims: [{ ...claim, kind: "guess" }] }),
    withVerification("claim of an unknown work", { claims: [{ ...claim, workId: "w-9" }] }),
    withVerification("claim of an unplanned objective", { claims: [{ ...claim, objective: "Z" }] }),
    withVerification("assessment of an unknown claim", {
      assessments: [{ ...verification.assessments[0], claimId: "c-x" }],
    }),
    withVerification("unknown verdict", {
      assessments: [{ ...verification.assessments[0], verdict: "plausible" }],
    }),
    withVerification("over-long claim", { claims: [{ ...claim, text: "x".repeat(1001) }] }),
    withVerification("follow-ups over the cap", { followUpsUsed: 3 }),
    withVerification("supported without a quote", {
      assessments: [{ ...verification.assessments[0], quote: null }],
    }),
    withVerification("quote on an unresolved claim", {
      assessments: [{ ...verification.assessments[0], verdict: "unresolved" }],
      coverage: [{ objective: "Objective", covered: false }],
    }),
    withVerification("claim assessed twice", {
      assessments: [verification.assessments[0], verification.assessments[0]],
    }),
    withVerification("verified work that does not exist", { verifiedWorks: ["w-1", "w-9"] }),
    withVerification("coverage the claims do not give", {
      coverage: [{ objective: "Objective", covered: false }],
    }),
    [
      "objective the claim's branch does not serve",
      section({
        ...verifying,
        plan: {
          ...verifying.plan,
          branches: [verifying.plan.branches[0], { ...verifying.plan.branches[1], objectives: [] }],
        },
        verification: { ...verification, claims: [{ ...claim, branchId: "branch-2" }] },
      }),
    ],
    withVerification("follow-up allocation without its execution", { followUps: [] }),
  ];
}

const storedClaim = { text: "Found", citationTokens: ["s1r1"], quote: "Found in the source" };

function claimRows(): [string, unknown][] {
  const withClaims = (claims: unknown) =>
    section({
      ...approved,
      executions: [{ ...done, finding: { ...done!.finding!, claims } }, running],
    });
  const broken: [string, unknown][] = [
    ["claims that are not a list", {}],
    ["more claims than the bound", Array.from({ length: 9 }, () => storedClaim)],
    ["a claim that is not an object", [null]],
    ["an empty claim", [{ ...storedClaim, text: "" }]],
    ["an over-long claim", [{ ...storedClaim, text: "x".repeat(301) }]],
    ["claim sources that are not a list", [{ ...storedClaim, citationTokens: "s1r1" }]],
    ["a claim without a source", [{ ...storedClaim, citationTokens: [] }]],
    ["more claim sources than the bound", [{ ...storedClaim, citationTokens: tokens(9, 8) }]],
    ["an over-long claim source", [{ ...storedClaim, citationTokens: tokens(1, 201) }]],
    ["an over-long claim quote", [{ ...storedClaim, quote: "q".repeat(501) }]],
    ["a claim without a quote field", [{ text: "Found", citationTokens: ["s1r1"] }]],
    ["quote sources that are not a list", [{ ...storedClaim, quoteTokens: "s1r1" }]],
    ["an empty list of quote sources", [{ ...storedClaim, quoteTokens: [] }]],
    ["a quote source the claim does not cite", [{ ...storedClaim, quoteTokens: ["s2r1"] }]],
    ["more quote sources than claim sources", [{ ...storedClaim, quoteTokens: ["s1r1", "s1r1"] }]],
    [
      "quote sources of an unquoted claim",
      [{ ...storedClaim, quote: null, quoteTokens: ["s1r1"] }],
    ],
  ];
  return broken.map(([label, claims]) => [label, withClaims(claims)]);
}

function omissionRows(): [string, unknown][] {
  const broken: [string, object][] = [
    ["a negative count of omitted characters", { omittedChars: -1 }],
    ["a count of omitted characters that is no safe integer", { omittedChars: 2 ** 53 }],
    ["a fractional count of omitted claims", { omittedClaims: 1.5 }],
  ];
  return broken.map(([label, counts]) => [
    label,
    section({
      ...approved,
      executions: [{ ...done, finding: { ...done!.finding!, ...counts } }, running],
    }),
  ]);
}

const reservedBudget = {
  ...approved.budget,
  reserveUsed: { searches: 2, modelRounds: 3 },
  openAllocations: [{ ...approved.budget.openAllocations[0]!, reserved: true }],
};

const reviewable = {
  ...approved,
  plan: {
    ...approved.plan,
    branches: [...approved.plan.branches, researchBranch(3, { priority: "optional" })],
  },
};
const proposedBranch = researchBranch(4, {
  priority: "optional",
  origin: "review",
  dependsOn: ["branch-1"],
  handoffFrom: ["branch-1"],
});
const proposedStep = {
  branch: proposedBranch,
  reason: "Tables disagree",
  evidence: {
    branchId: "branch-1",
    claim: "x".repeat(300),
    quote: "q".repeat(500),
    citationTokens: tokens(8, 200),
    sites: Array.from({ length: 8 }, () => "example.test"),
  },
  mayCarryNotes: true,
};
const cancelled = { branchId: "branch-3", reason: "r".repeat(4000) };
const proposed = {
  reviewedLevel: 0,
  rounds: 3,
  proposal: { add: [proposedStep], cancel: [cancelled] },
};
const reviewDecision = {
  decisionId: "decision-review",
  kind: "plan-review" as const,
  artifactRevision: reviewable.plan.revision,
};
const awaitingReview = { ...reviewable, pending: reviewDecision };

function reviewRows(): [string, unknown][] {
  const withReview = (label: string, patch: object): [string, unknown] => [
    label,
    section({ ...awaitingReview, review: { ...proposed, ...patch } }),
  ];
  const withProposal = (label: string, patch: object) =>
    withReview(label, { proposal: { ...proposed.proposal, ...patch } });
  const withStep = (label: string, patch: object) =>
    withProposal(label, { add: [{ ...proposedStep, ...patch }] });
  const withBranch = (label: string, patch: object) =>
    withStep(label, { branch: { ...proposedBranch, ...patch } });
  const withEvidence = (label: string, patch: object) =>
    withStep(label, { evidence: { ...proposedStep.evidence, ...patch } });
  const second = { ...proposedBranch, branchId: "branch-5" };
  return [
    ["review before approval", section({ ...pending, review: { ...proposed, proposal: null } })],
    ["proposal without its review decision", section({ ...reviewable, review: proposed })],
    withReview("review decision without a proposal", { proposal: null }),
    [
      "review decision after gathering",
      section({ ...awaitingReview, phase: "synthesizing", review: proposed }),
    ],
    [
      "review decision on another plan revision",
      section({
        ...awaitingReview,
        pending: { ...reviewDecision, artifactRevision: reviewDecision.artifactRevision + 1 },
        review: proposed,
      }),
    ],
    withReview("reviewed level below the start", { reviewedLevel: -2 }),
    withReview("reviewed level no plan can reach", { reviewedLevel: 24 }),
    withReview("more review rounds than the preset", { rounds: 4 }),
    withReview("proposal that is not an object", { proposal: 7 }),
    withProposal("added steps that are not a list", { add: {} }),
    withProposal("cancelling a required branch", {
      cancel: [{ ...cancelled, branchId: "branch-2" }],
    }),
    withProposal("cancelling a branch twice", { cancel: [cancelled, cancelled] }),
    withProposal("more steps than reviews may add", {
      add: [4, 5, 6, 7].map((index) => ({
        ...proposedStep,
        branch: { ...proposedBranch, branchId: `branch-${index}` },
      })),
    }),
    withProposal("step waiting for another proposed step", {
      add: [
        proposedStep,
        { ...proposedStep, branch: { ...second, dependsOn: ["branch-1", "branch-4"] } },
      ],
    }),
    withBranch("step passing as a planned branch", { origin: undefined }),
    [
      "plan branch of an unknown origin",
      section({
        ...reviewable,
        plan: {
          ...reviewable.plan,
          branches: [
            { ...reviewable.plan.branches[0], origin: "model" },
            ...reviewable.plan.branches.slice(1),
          ],
        },
      }),
    ],
    withProposal("over-long cancel reason", {
      cancel: [{ ...cancelled, reason: "r".repeat(4001) }],
    }),
    withBranch("required step", { priority: "required" }),
    withBranch("disabled step", { enabled: false }),
    withBranch("step wider than its evidence", { sourceScope: "indexAndWeb" }),
    withBranch("step without the handoff of its evidence", { handoffFrom: [] }),
    withStep("step without a reason", { reason: "" }),
    withStep("notes flag that is not boolean", { mayCarryNotes: "no" }),
    withEvidence("over-long evidence claim", { claim: "x".repeat(301) }),
    withEvidence("over-long evidence quote", { quote: "q".repeat(501) }),
    withEvidence("more evidence sources than the bound", { citationTokens: tokens(9, 8) }),
    withEvidence("more evidence sites than the bound", {
      sites: Array.from({ length: 9 }, () => "example.test"),
    }),
  ];
}

const remark = {
  remarkId: "remark-1",
  section: 2,
  quote: "a line",
  problem: "The claim has no support.",
  needs: "research",
  title: "Check the claim",
  task: "Find a source for the claim.",
};
const reviewed = {
  ...approved,
  phase: "reviewing",
  reportReview: {
    draft: "## One\n\nText.\n",
    concise: false,
    cut: false,
    rounds: [{ remarks: [remark], revised: true }],
    done: false,
  },
};

const fixBranch = researchBranch(3, {
  priority: "optional",
  origin: "review",
  reviewRound: 4,
  dependsOn: ["branch-1"],
  handoffFrom: ["branch-1"],
});
const fixed = {
  ...reviewed,
  plan: { ...approved.plan, branches: [...approved.plan.branches, fixBranch] },
  reportReview: {
    ...reviewed.reportReview,
    rounds: [{ remarks: [remark], revised: false, branches: Array<string>(3).fill("branch-3") }],
  },
};

const proposedFix = {
  remarkId: "remark-1",
  needsApproval: false,
  branch: researchBranch(3, {
    expectedOutput: "",
    priority: "optional",
    origin: "review",
    dependsOn: ["branch-1"],
    handoffFrom: ["branch-1"],
  }),
};
const reportDecision = {
  decisionId: "decision-fix",
  kind: "report-review",
  artifactRevision: approved.plan.revision,
};
const proposingRound = { remarks: [remark], revised: false, proposal: [proposedFix] };
const proposing = {
  ...reviewed,
  pending: reportDecision,
  reportReview: { ...reviewed.reportReview, rounds: [proposingRound] },
};
const fixNumbered = (index: number, patch: object = {}) => ({
  ...proposedFix,
  branch: { ...proposedFix.branch, branchId: `branch-${index}`, ...patch },
});

function reportDecisionRows(): [string, unknown][] {
  const withRounds = (label: string, round: object, patch: object = {}): [string, unknown] => [
    label,
    section({
      ...proposing,
      ...patch,
      reportReview: { ...reviewed.reportReview, rounds: [{ ...proposingRound, ...round }] },
    }),
  ];
  const withFix = (label: string, patch: object) =>
    withRounds(label, { proposal: [{ ...proposedFix, ...patch }] });
  const withBranch = (label: string, patch: object) =>
    withFix(label, { branch: { ...proposedFix.branch, ...patch } });
  return [
    ["proposal without its decision", section({ ...proposing, pending: null })],
    ["report decision without a proposal", section({ ...reviewed, pending: reportDecision })],
    ["report decision outside the review", section({ ...approved, pending: reportDecision })],
    [
      "report decision off the plan revision",
      section({ ...proposing, pending: { ...reportDecision, artifactRevision: 7 } }),
    ],
    [
      "declined that is not true",
      section({
        ...reviewed,
        reportReview: {
          ...reviewed.reportReview,
          rounds: [{ remarks: [remark], revised: true, declined: false }],
        },
      }),
    ],
    withRounds("proposal on a revised round", { revised: true }),
    withRounds(
      "proposal beside branches the round already added",
      { branches: ["branch-3"], proposal: [fixNumbered(4)] },
      { plan: fixed.plan },
    ),
    withRounds("empty proposal", { proposal: [] }),
    withRounds("proposal that is not a list", { proposal: "branch-3" }),
    withRounds("more fixes than a round may add", {
      proposal: [3, 4, 5, 6].map((index) => fixNumbered(index)),
    }),
    withRounds("fix that is not a record", { proposal: [null] }),
    withRounds("fix of a remark for the text", { remarks: [{ ...remark, needs: "rewrite" }] }),
    withFix("fix of no remark of its round", { remarkId: "remark-9" }),
    withFix("approval flag that is not a boolean", { needsApproval: "no" }),
    withBranch("malformed fix branch", { title: 7 }),
    withBranch("fix branch without a task", { task: " " }),
    withBranch("fix branch with an output the user is not shown", { expectedOutput: "Notes" }),
    withBranch("fix title over a remark's bound", { title: "t".repeat(201) }),
    withBranch("fix branch no review added", { origin: undefined }),
    withBranch("required fix branch", { priority: "required" }),
    withBranch("disabled fix branch", { enabled: false }),
    withBranch("fix branch that waits for nothing", { dependsOn: [], handoffFrom: [] }),
    withBranch("fix branch searching more than the one it waits for", {
      sourceScope: "indexAndWeb",
    }),
    withBranch("fix branch reusing an id of the plan", { branchId: "branch-2" }),
    withRounds("fix branch that waits for another proposed one", {
      proposal: [
        proposedFix,
        fixNumbered(4, { dependsOn: ["branch-3"], handoffFrom: ["branch-3"] }),
      ],
    }),
  ];
}

function reportReviewRows(): [string, unknown][] {
  const withReview = (label: string, patch: object): [string, unknown] => [
    label,
    section({ ...reviewed, reportReview: { ...reviewed.reportReview, ...patch } }),
  ];
  const round = (revised: boolean, ...remarks: (object | null)[]) => ({ remarks, revised });
  return [
    ["reviewing without a report review", section({ ...reviewed, reportReview: undefined })],
    ["report review in another phase", section({ ...reviewed, phase: "synthesizing" })],
    ["reviewing without an approved plan", section({ ...reviewed, plan: pending.plan })],
    withReview("more rounds than the preset allows", {
      rounds: Array.from({ length: 5 }, () => round(true)),
    }),
    withReview("draft over the limit", { draft: "x".repeat(MAX_REPORT_DRAFT_CHARS + 1) }),
    withReview("remark id shared by two rounds", {
      rounds: [round(true, remark), round(false, remark)],
    }),
    withReview("unrevised round that is not the last", {
      rounds: [round(false, remark), round(true, { ...remark, remarkId: "remark-2" })],
    }),
    withReview("seven remarks in a round", {
      rounds: [
        round(
          true,
          ...Array.from({ length: 7 }, (_, index) => ({ ...remark, remarkId: `remark-${index}` })),
        ),
      ],
    }),
    withReview("research remark without a task", {
      rounds: [round(true, { ...remark, task: "" })],
    }),
    withReview("empty draft", { draft: "" }),
    ...(["concise", "cut", "done"] as const).map((field) =>
      withReview(`${field} that is not a boolean`, { [field]: "no" }),
    ),
    withReview("revised that is not a boolean", { rounds: [{ remarks: [], revised: 1 }] }),
    ...(
      [
        ["round branches that are not a list", "branch-3"],
        ["round naming a branch outside the plan", ["branch-9"]],
        ["round naming a branch no review added", ["branch-1"]],
        ["round naming more branches than a round may add", Array(4).fill("branch-3")],
      ] as const
    ).map(([label, branches]): [string, unknown] => [
      label,
      section({
        ...fixed,
        reportReview: {
          ...fixed.reportReview,
          rounds: [{ remarks: [], revised: true, branches }],
        },
      }),
    ]),
    withReview("rounds that are not a list", { rounds: {} }),
    withReview("round that is an array", { rounds: [[]] }),
    withReview("round that is null", { rounds: [null] }),
    withReview("remarks that are not a list", { rounds: [{ remarks: {}, revised: true }] }),
    ...(
      [
        ["remark that is not a record", null],
        ["remark id with a foreign character", { ...remark, remarkId: "remark 1" }],
        ["remark in section zero", { ...remark, section: 0 }],
        ["remark in a fractional section", { ...remark, section: 1.5 }],
        ["quote that is not text", { ...remark, quote: 7 }],
        ["over-long quote", { ...remark, quote: "q".repeat(601) }],
        ["empty problem", { ...remark, problem: "" }],
        ["over-long problem", { ...remark, problem: "p".repeat(601) }],
        ["need outside the enum", { ...remark, needs: "other" }],
        ["over-long title", { ...remark, title: "t".repeat(201) }],
        ["over-long task", { ...remark, task: "k".repeat(601) }],
        ["research remark without a title", { ...remark, title: "" }],
      ] as const
    ).map(([label, entry]) => withReview(label, { rounds: [round(true, entry)] })),
  ];
}

function boundaryReview() {
  const at = (index: number) => ({
    ...remark,
    remarkId: `remark-${index}`,
    quote: "q".repeat(600),
    problem: "p".repeat(600),
    title: "t".repeat(200),
    task: "k".repeat(600),
  });
  return {
    ...reviewed,
    reportReview: {
      draft: "x".repeat(MAX_REPORT_DRAFT_CHARS),
      concise: true,
      cut: true,
      rounds: [
        { remarks: Array.from({ length: 6 }, (_, index) => at(index)), revised: true },
        { remarks: [], revised: true },
        { remarks: [], revised: true },
        { remarks: [{ ...at(9), needs: "rewrite", title: "", task: "" }], revised: false },
      ],
      done: true,
    },
  };
}

function section(active: unknown, history: unknown[] = []) {
  return { schema: 1, active, history };
}

describe("deep research section validation", () => {
  it("rejects malformed and inconsistent sections as unreadable", () => {
    const oversizedHistory = Array.from({ length: MAX_RESEARCH_HISTORY + 1 }, () => ended);
    Object.defineProperty(oversizedHistory, 0, {
      get() {
        throw new Error("An oversized history must not read entries");
      },
    });
    expect(validateResearchSection(section(null, oversizedHistory))).toEqual({
      ok: false,
      message: "The research history is malformed.",
    });
    const rows: [string, unknown][] = [
      ["unknown schema", { ...section(pending), schema: 2 }],
      ["unsafe revision", section({ ...pending, revision: 2 ** 53 })],
      ["negative revision", section({ ...pending, revision: -1 })],
      ["fractional revision", section({ ...pending, revision: 1.5 })],
      ["unknown phase", section({ ...pending, phase: "dreaming", pending: null })],
      ["inner schema", section({ ...pending, schema: 2 })],
      ["terminal phase as active", section({ ...pending, phase: "completed", pending: null })],
      [
        "limits off preset",
        section({
          ...pending,
          plan: { ...pending.plan!, limits: { ...presetLimits("thorough"), searchesTotal: 999 } },
        }),
      ],
      ["decision in planning", section({ ...pending, phase: "planning" })],
      ["plan decision without plan", section({ ...pending, plan: null })],
      [
        "artifact revision off plan",
        section({ ...pending, pending: { ...pending.pending!, artifactRevision: 7 } }),
      ],
      [
        "approved while awaiting",
        section({ ...pending, plan: { ...pending.plan!, approvedAt: "2026-01-02T00:00:00.000Z" } }),
      ],
      ["gathering without approval", section({ ...approved, plan: pending.plan })],
      [
        "unbounded timestamp",
        section({
          ...pending,
          createdAt: "Thursday, January 1, 2026 00:00:00 GMT+0000 (Coordinated Universal Time)",
        }),
      ],
      ["non-terminal phase in history", section(null, [{ ...ended, phase: "gathering" }])],
      ["bad timestamp in history", section(null, [{ ...ended, updatedAt: "yesterday" }])],
      ["over-long history reason", section(null, [{ ...ended, terminalReason: "r".repeat(4001) }])],
      [
        "over-long missing branch title",
        section(null, [
          {
            ...ended,
            report: {
              ...ended.report,
              missingBranches: [{ branchId: "branch-2", reason: "Time", title: "t".repeat(4001) }],
            },
          },
        ]),
      ],
      [
        "summary failure that is not text",
        section(null, [{ ...ended, report: { ...ended.report, summaryFailure: 42 } }]),
      ],
      [
        "report scale above the objective bound",
        section(null, [
          {
            ...ended,
            report: { ...ended.report, scale: { objectives: 13, activeMs: 0, activeLimitMs: 0 } },
          },
        ]),
      ],
      [
        "report stats with a negative counter",
        section(null, [
          { ...ended, report: { ...ended.report, stats: { ...reportStats, sourcesFound: -1 } } },
        ]),
      ],
      [
        "report stats citing more sources than were found",
        section(null, [
          { ...ended, report: { ...ended.report, stats: { ...reportStats, sourcesCited: 13 } } },
        ]),
      ],
      [
        "report stats naming an uncited branch with an empty title",
        section(null, [
          {
            ...ended,
            report: {
              ...ended.report,
              stats: { ...reportStats, uncitedBranches: [{ branchId: "branch-1", title: "" }] },
            },
          },
        ]),
      ],
      [
        "report stats naming an uncited branch without a valid id",
        section(null, [
          {
            ...ended,
            report: {
              ...ended.report,
              stats: { ...reportStats, uncitedBranches: [{ branchId: "no id!", title: "T" }] },
            },
          },
        ]),
      ],
      [
        "covered objectives above the objective bound",
        section(null, [
          {
            ...ended,
            report: {
              ...ended.report,
              verification: { ...ended.report.verification, coveredObjectives: 13 },
            },
          },
        ]),
      ],
      [
        "too many objectives",
        section({
          ...pending,
          plan: researchPlan(undefined, "thorough", {
            objectives: Array.from({ length: 13 }, (_, i) => `O${i}`),
          }),
        }),
      ],
      [
        "execution of unknown branch",
        section({ ...approved, executions: [{ ...done, branchId: "x" }] }),
      ],
      [
        "completed without finding",
        section({ ...approved, executions: [{ ...done, finding: null }, running] }),
      ],
      [
        "duplicate work id",
        section({ ...approved, executions: [done, { ...running, workId: "w-1" }] }),
      ],
      ["executions before approval", section({ ...pending, executions: [running] })],
      [
        "finding over the bound",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, text: "x".repeat(30_001) } },
            running,
          ],
        }),
      ],
      ["open allocation without running work", section({ ...approved, executions: [done] })],
      [
        "unknown closure reason",
        section({
          ...approved,
          budget: { ...approved.budget, closed: { reason: "bored", dimension: null } },
        }),
      ],
      [
        "negative consumption",
        section({
          ...approved,
          budget: { ...approved.budget, consumed: { ...approved.budget.consumed, searches: -1 } },
        }),
      ],
      ...budgetRows(),
      ...sessionRows(),
      ...briefAndVerificationRows(),
      ...discoveryRows(),
      [
        "more tokens than the bound",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, citationTokens: tokens(201, 8) } },
            running,
          ],
        }),
      ],
      [
        "over-long token",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, citationTokens: tokens(1, 201) } },
            running,
          ],
        }),
      ],
      [
        "more unread sources than the bound",
        section({
          ...approved,
          executions: [
            {
              ...done,
              finding: {
                ...done!.finding!,
                unreadSources: Array.from({ length: 6 }, (_, index) => `https://e.test/${index}`),
              },
            },
            running,
          ],
        }),
      ],
      [
        "a negative count of cited unread sources",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, citedUnreadSources: -1 } },
            running,
          ],
        }),
      ],
      [
        "more cited unread sources than citations may exist",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, citedUnreadSources: 201 } },
            running,
          ],
        }),
      ],
      [
        "a negative count of unread sources",
        section({
          ...approved,
          executions: [{ ...done, finding: { ...done!.finding!, unreadSourceCount: -1 } }, running],
        }),
      ],
      [
        "more unread sources than the stored bound",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, unreadSourceCount: 201 } },
            running,
          ],
        }),
      ],
      [
        "an over-long unread source",
        section({
          ...approved,
          executions: [
            {
              ...done,
              finding: { ...done!.finding!, unreadSources: [`https://e.test/${"x".repeat(500)}`] },
            },
            running,
          ],
        }),
      ],
      ...claimRows(),
      ...omissionRows(),
      ...reviewRows(),
      ...reportReviewRows(),
      ...reportDecisionRows(),
      [
        "finding over the encoded size",
        section({
          ...approved,
          executions: [
            { ...done, finding: { ...done!.finding!, text: "\u0001".repeat(10_000) } },
            running,
          ],
        }),
      ],
      ["report in an active research", section({ ...approved, report: ended.report })],
      ["report failure over its bound", section({ ...approved, reportFailure: "x".repeat(501) })],
      ["report failure that is not text", section({ ...approved, reportFailure: 42 })],
      [
        "malformed history report",
        section(null, [{ ...ended, report: { ...ended.report, quality: "great" } }]),
      ],
    ];
    for (const [label, value] of rows) {
      expect(validateResearchSection(value).ok, label).toBe(false);
    }
  });

  it("accepts consistent sections and drops unknown keys", () => {
    const scaled = {
      ...ended,
      report: {
        ...ended.report,
        missingBranches: [{ branchId: "branch-2", reason: "Time", title: "Tides" }],
        scale: { objectives: 12, activeMs: 1_000, activeLimitMs: 2_000 },
        stats: reportStats,
        summaryFailure: "The report came back empty.",
        verification: { ...ended.report.verification, coveredObjectives: 12 },
      },
    };
    const rebuilt = validateResearchSection(section(approved, [scaled]));
    expect(rebuilt.ok && rebuilt.value).toEqual(section(approved, [scaled]));
    const shortened = (shortenedBranches: unknown) =>
      validateResearchSection(
        section(approved, [
          {
            ...scaled,
            report: { ...scaled.report, stats: { ...reportStats, shortenedBranches } },
          },
        ]),
      );
    const branches = [{ branchId: "branch-1", title: "Currents" }];
    expect(shortened(branches)).toMatchObject({
      value: { history: [{ report: { stats: { shortenedBranches: branches } } }] },
    });
    expect(shortened([{ branchId: "no id!", title: "T" }])).toEqual({
      ok: true,
      value: section(approved, [scaled]),
    });
    const failed = { ...approved, reportFailure: "x".repeat(500) };
    expect(validateResearchSection(section(failed))).toEqual({ ok: true, value: section(failed) });
    const wave = {
      ...approved,
      sessionByBranch: { "branch-1": "session-1" },
      executions: [
        {
          ...done!,
          path: "sub-agent",
          finding: {
            ...done!.finding!,
            unreadSources: ["https://e.test/a"],
            citedUnreadSources: 1,
            unreadSourceCount: 31,
            unreadCitedTokens: Array<string>(200).fill("s1r1"),
            omittedChars: 3_617,
            omittedClaims: 0,
            claims: [
              {
                text: "x".repeat(300),
                citationTokens: tokens(8, 200),
                quote: "q".repeat(500),
                quoteTokens: tokens(8, 200).slice(1),
              },
              { ...storedClaim, quote: null },
              ...Array.from({ length: 6 }, () => storedClaim),
            ],
          },
          runRef: { sessionId: "session-1", runId: "run-1", resultRevision: 2 },
        },
        running,
      ],
      budget: { ...approved.budget, closed: { reason: "time", dimension: null } },
    };
    const grown = {
      ...approved,
      plan: researchPlan(
        Array.from({ length: 10 }, (_, index) => researchBranch(index + 1)),
        "thorough",
        { approvedAt: approved.plan.approvedAt },
      ),
      budget: { ...approved.budget, consumed: { ...approved.budget.consumed, modelRounds: 300 } },
      sessionByBranch: Object.fromEntries(
        Array.from({ length: 7 }, (_, index) => [`branch-${index + 1}`, `session-${index + 1}`]),
      ),
    };
    expect(validateResearchSection(section(grown)).ok).toBe(true);
    const reserved = section({ ...awaitingReview, budget: reservedBudget, review: proposed });
    const readReserved = validateResearchSection(reserved);
    expect(readReserved.ok && readReserved.value).toEqual(reserved);
    for (const review of [initialPlanReview(), { ...proposed, reviewedLevel: 9, proposal: null }]) {
      const stored = section({ ...reviewable, review });
      const read = validateResearchSection(stored);
      expect(read.ok && read.value).toEqual(stored);
    }
    const waiting = {
      ...reviewed.reportReview,
      rounds: [...reviewed.reportReview.rounds, { remarks: [], revised: false }],
    };
    const stale = {
      decisionId: "decision-stale",
      kind: "stale-plan",
      artifactRevision: approved.plan.revision,
    };
    for (const state of [
      reviewed,
      { ...reviewed, pending: stale },
      { ...reviewed, reportReview: waiting },
      boundaryReview(),
      { ...reviewed, reportReview: { ...reviewed.reportReview, asked: 1 } },
      { ...reviewed, reportReview: { ...reviewed.reportReview, rounds: [], asked: 1, done: true } },
      fixed,
      proposing,
      {
        ...proposing,
        reportReview: {
          ...reviewed.reportReview,
          rounds: [
            {
              ...proposingRound,
              proposal: [3, 4, 5].map((index) => fixNumbered(index, { title: "t".repeat(200) })),
            },
          ],
        },
      },
      {
        ...reviewed,
        reportReview: {
          ...reviewed.reportReview,
          rounds: [{ remarks: [remark], revised: false, declined: true }],
        },
      },
    ]) {
      const stored = section(state);
      const readReview = validateResearchSection(stored);
      expect(readReview.ok && readReview.value).toEqual(stored);
    }
    expect(readReportReview(reviewed.reportReview, approved.plan)).toEqual(reviewed.reportReview);
    const readAsked = (asked: unknown) =>
      readReportReview({ ...reviewed.reportReview, asked }, approved.plan);
    expect(readAsked(undefined)).not.toHaveProperty("asked");
    for (const [asked, kept] of [
      [0, false],
      [1, true],
      [4, true],
      [5, false],
      [1.5, false],
      ["1", false],
    ] as const) {
      const read = readAsked(asked);
      expect(read).toMatchObject({ draft: reviewed.reportReview.draft, done: false });
      if (kept) expect(read).toHaveProperty("asked", asked);
      else expect(read).not.toHaveProperty("asked");
    }
    expect(readReportReview(reviewed.reportReview, pending.plan)).toBeUndefined();
    expect(readReportReview(reviewed.reportReview, null)).toBeUndefined();
    expect([undefined, null].map((value) => readReportReview(value, null))).toEqual([null, null]);
    for (const branch of [
      ...[0, 5, 1.5, "1"].map((reviewRound) => ({ ...fixBranch, reviewRound })),
      { ...fixBranch, origin: undefined },
    ]) {
      const kept = validateResearchSection(
        section({
          ...reviewed,
          plan: { ...approved.plan, branches: [...approved.plan.branches, branch] },
        }),
      );
      expect(kept.ok).toBe(true);
      expect(JSON.stringify(kept)).not.toContain("reviewRound");
    }
    const midWave = validateResearchSection(section(wave));
    expect(midWave.ok && midWave.value).toEqual(section(wave));
    const overBound = Array<string>(201).fill("s1r1");
    for (const unreadCitedTokens of [["foreign"], ["s1r1", 7], overBound, "s1r1"]) {
      const advisory = section({
        ...approved,
        executions: [{ ...done, finding: { ...done!.finding!, unreadCitedTokens } }, running],
      });
      const kept = validateResearchSection(advisory);
      expect(kept.ok && JSON.stringify(kept.value)).not.toContain("unreadCitedTokens");
      expect(kept.ok && kept.value.active?.executions[0]?.finding?.text).toBe("Found");
    }
    const legacy = { ...approved } as Partial<typeof approved>;
    delete (legacy as { sessionByBranch?: unknown }).sessionByBranch;
    delete (legacy as { brief?: unknown }).brief;
    delete (legacy as { verification?: unknown }).verification;
    expect(validateResearchSection(section(legacy)).ok).toBe(true);
    const { verification: _counts, ...legacyReport } = ended.report;
    expect(validateResearchSection(section(null, [{ ...ended, report: legacyReport }])).ok).toBe(
      true,
    );
    for (const state of discoveryStages()) {
      const read = validateResearchSection(section(state));
      expect(read.ok && read.value).toEqual(section(state));
    }
    for (const state of [clarifying, verifying]) {
      const read = validateResearchSection(section(state));
      expect(read.ok && read.value, state.phase).toEqual(section(state));
    }
    const result = validateResearchSection({
      ...section({ ...pending, extra: 1, plan: { ...pending.plan!, extra: 2 } }, [
        { ...ended, extra: 3 },
      ]),
      extra: 4,
    });
    expect(result.ok && JSON.stringify(result.value)).not.toContain("extra");
  });
});
