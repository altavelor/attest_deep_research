import type { SubAgentImportRecord, SubAgentStateSnapshot } from "./stateSnapshot";
import { validateSubAgentState } from "./stateValidation";

export function splitSessionsByParentRuns(
  snapshot: SubAgentStateSnapshot,
  parentRunIds: ReadonlySet<string>,
): { removable: string[]; continued: string[] } {
  const removable: string[] = [];
  const continued: string[] = [];
  for (const { session, runs } of snapshot.records) {
    const allRunsRemoved =
      runs.length === 0
        ? parentRunIds.has(session.parentRunId)
        : runs.every((run) => parentRunIds.has(run.parentRunId));
    if (allRunsRemoved) {
      removable.push(session.subAgentSessionId);
    } else if (runs.some((run) => parentRunIds.has(run.parentRunId))) {
      continued.push(session.subAgentSessionId);
    }
  }
  return { removable, continued };
}

export function removeSubAgentSessions(
  snapshot: SubAgentStateSnapshot,
  sessionIds: ReadonlySet<string>,
  parentRunIds: ReadonlySet<string>,
): { snapshot: SubAgentStateSnapshot; removedImports: SubAgentImportRecord[] } {
  const keptSession = (entry: { sessionId: string }) => !sessionIds.has(entry.sessionId);
  const createRequestIds = new Set<string>();
  const records = snapshot.records.filter(({ session }) => {
    if (!sessionIds.has(session.subAgentSessionId)) return true;
    createRequestIds.add(session.createRequestId);
    return false;
  });
  const batches = snapshot.batches?.filter(
    (batch) =>
      !parentRunIds.has(batch.parentRunId) && batch.refs.every(({ ref }) => keptSession(ref)),
  );
  const updated: SubAgentStateSnapshot = {
    ...snapshot,
    revision: snapshot.revision + 1,
    records,
    creates: snapshot.creates.filter((create) => !createRequestIds.has(create.createRequestId)),
    submissions: snapshot.submissions.filter(keptSession),
    imports: snapshot.imports.filter(keptSession),
    pendingActions: snapshot.pendingActions.filter(keptSession),
    observation: snapshot.observation.filter(keptSession),
    recoveryMarkers: snapshot.recoveryMarkers.filter(
      (marker) => !parentRunIds.has(marker.parentRunId),
    ),
    ...(batches === undefined ? {} : { batches }),
  };
  const validation = validateSubAgentState(updated);
  if (!validation.ok) throw new Error(validation.message);
  return {
    snapshot: updated,
    removedImports: snapshot.imports.filter((entry) => !keptSession(entry)),
  };
}
