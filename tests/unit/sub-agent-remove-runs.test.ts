import { describe, expect, it } from "vitest";

import {
  removeSubAgentSessions,
  splitSessionsByParentRuns,
  validateSubAgentState,
  type SubAgentSessionRecord,
  type SubAgentStateSnapshot,
} from "@core/research/subAgent";
import { subAgentSection } from "../support/chatDocuments";
import {
  AT,
  applyAll,
  batchRecord,
  readySubAgentRecord,
  runToImport,
} from "../support/subAgentSessions";

function readySession(sessionId: string, parentRunId: string): SubAgentSessionRecord {
  const record = readySubAgentRecord(sessionId);
  return { ...record, session: { ...record.session, parentRunId } };
}

function sessionWithRun(
  sessionId: string,
  parentRunId: string,
  runId: string,
): SubAgentSessionRecord {
  return applyAll(readySession(sessionId, parentRunId), runToImport(runId));
}

function dependentRows(record: SubAgentSessionRecord, runId: string) {
  const {
    subAgentSessionId: sessionId,
    chatSessionId: chatId,
    createRequestId,
    parentRunId,
  } = record.session;
  const submissionId = `submit-${runId}`;
  return {
    create: {
      createRequestId,
      normalizedInputDigest: `create-digest-${sessionId}`,
      candidateSessionId: sessionId,
      status: "published",
      publishedSessionId: sessionId,
      terminalReason: null,
    },
    submission: {
      submissionId,
      sessionId,
      runId,
      normalizedCommandDigest: `command-digest-${runId}`,
      receipt: { submissionId, sessionId, runId, acceptedAt: AT },
    },
    imported: {
      state: "prepared",
      importId: `import-${runId}`,
      chatId,
      sessionId,
      runId,
      evidenceDigest: `evidence-digest-${runId}`,
      generation: 1,
      evidence: [],
      aliases: [],
      answerText: "",
      createdAt: AT,
    },
    action: {
      state: "settled",
      actionKey: `action-${runId}`,
      sessionId,
      runId,
      attempt: 1,
      action: "search",
      ordinal: 0,
      fenceGeneration: 1,
    },
    observation: {
      kind: "phase",
      observationId: `observation-${runId}`,
      sessionId,
      runId,
      cited: false,
      payload: "Search",
    },
    marker: {
      parentRunId,
      terminalReason: "Stopped",
      createdAt: AT,
      fencedRunIds: [runId],
      cancelledImports: [],
      unresolvedActionKeys: [],
    },
  } as const;
}

describe("splitSessionsByParentRuns", () => {
  it("classifies sessions by all their runs and uses the session parent when there are no runs", () => {
    const removed = sessionWithRun("session-removed", "parent-last", "run-removed");
    const continued = sessionWithRun("session-continued", "parent-last", "run-last");
    const [latest] = continued.runs;
    const previous = {
      ...latest,
      subAgentRunId: "run-previous",
      parentRunId: "parent-earlier",
    };
    const untouched = sessionWithRun("session-untouched", "parent-earlier", "run-untouched");
    const snapshot = subAgentSection([
      readySession("session-ready", "parent-last"),
      { ...continued, runs: [previous, latest], session: { ...continued.session, runCount: 2 } },
      untouched,
      removed,
      readySession("session-ready-earlier", "parent-earlier"),
    ]);

    expect(splitSessionsByParentRuns(snapshot, new Set(["parent-last"]))).toEqual({
      removable: ["session-ready", "session-removed"],
      continued: ["session-continued"],
    });
  });
});

describe("removeSubAgentSessions", () => {
  it("removes the session and its dependants, returning the removed import and a valid new revision", () => {
    const removed = sessionWithRun("session-1", "parent-last", "run-1");
    const kept = sessionWithRun("session-2", "parent-earlier", "run-2");
    const removedRows = dependentRows(removed, "run-1");
    const keptRows = dependentRows(kept, "run-2");
    const unfinishedCreate = {
      ...removedRows.create,
      status: "pending",
      createRequestId: "create-parent-last-pending",
      candidateSessionId: "session-pending",
      publishedSessionId: null,
    } satisfies SubAgentStateSnapshot["creates"][number];
    const removedBatch = batchRecord({ parentRunId: "parent-earlier" });
    const snapshot = Object.freeze(
      subAgentSection([removed, kept], {
        creates: [removedRows.create, keptRows.create, unfinishedCreate],
        submissions: [removedRows.submission, keptRows.submission],
        imports: [removedRows.imported, keptRows.imported],
        pendingActions: [removedRows.action, keptRows.action],
        observation: [removedRows.observation, keptRows.observation],
        batches: [removedBatch],
        recoveryMarkers: [removedRows.marker, keptRows.marker],
      }),
    );
    const sessionIds = new Set(["session-1"]);
    const parentRunIds = new Set(["parent-last"]);

    expect(validateSubAgentState(snapshot).ok).toBe(true);
    const result = removeSubAgentSessions(snapshot, sessionIds, parentRunIds);

    expect(result.snapshot.records).toEqual([kept]);
    expect(result.snapshot.creates).toEqual([keptRows.create, unfinishedCreate]);
    expect(result.snapshot.submissions).toEqual([keptRows.submission]);
    expect(result.snapshot.imports).toEqual([keptRows.imported]);
    expect(result.snapshot.pendingActions).toEqual([keptRows.action]);
    expect(result.snapshot.observation).toEqual([keptRows.observation]);
    expect(result.snapshot.batches).toEqual([]);
    expect(result.snapshot.recoveryMarkers).toEqual([keptRows.marker]);
    expect(result.snapshot.revision).toBe(snapshot.revision + 1);
    expect(result.removedImports).toEqual([removedRows.imported]);
    expect(validateSubAgentState(result.snapshot).ok).toBe(true);
    expect(snapshot.records).toEqual([removed, kept]);
    expect(snapshot.imports).toEqual([removedRows.imported, keptRows.imported]);

    expect(() =>
      removeSubAgentSessions(
        { ...snapshot, revision: Number.MAX_SAFE_INTEGER },
        sessionIds,
        parentRunIds,
      ),
    ).toThrow("Sub-agent state has an invalid field: revision.");
  });

  it("removes a batch owned by a removed parent run even when it has no refs", () => {
    const kept = sessionWithRun("session-1", "parent-1", "run-1");
    const keptBatch = batchRecord();
    const removedBatch = batchRecord({ batchId: "batch-2", parentRunId: "parent-last", refs: [] });
    const snapshot = subAgentSection([kept], { batches: [removedBatch, keptBatch] });

    expect(
      removeSubAgentSessions(snapshot, new Set(), new Set(["parent-last"])).snapshot.batches,
    ).toEqual([keptBatch]);
  });
});
