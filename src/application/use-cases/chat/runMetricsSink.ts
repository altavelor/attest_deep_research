import type { RunMetrics } from "@application/contracts/research";
import type { ChatSessionChangeKind, ChatSessionState } from "./chatSessionTypes";

export function createRunMetricsSink(options: {
  state: ChatSessionState;
  isFenced: () => boolean;
  emit: (kind: ChatSessionChangeKind) => void;
}): (metrics: RunMetrics) => void {
  const { state, isFenced, emit } = options;
  return (metrics) => {
    if (isFenced()) return;
    state.runMetrics = metrics;
    emit("metrics");
  };
}
