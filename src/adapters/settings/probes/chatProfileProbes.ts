export interface ChatProfileProbeTasks<TTools, TResponses, TReasoning = never, TVision = never> {
  probeTools?: () => Promise<TTools>;
  probeResponses?: () => Promise<TResponses>;
  probeReasoning?: () => Promise<TReasoning>;
  probeVision?: () => Promise<TVision>;
  onTools: (result: TTools) => void | Promise<void>;
  onResponses: (result: TResponses) => void | Promise<void>;
  onReasoning?: (result: TReasoning) => void | Promise<void>;
  onVision?: (result: TVision) => void | Promise<void>;
  onToolsError?: (error: unknown) => void;
  onResponsesError?: (error: unknown) => void;
  onReasoningError?: (error: unknown) => void;
  onVisionError?: (error: unknown) => void;
  onError?: (error: unknown) => void;
}

export function startChatProfileProbes<TTools, TResponses, TReasoning = never, TVision = never>(
  tasks: ChatProfileProbeTasks<TTools, TResponses, TReasoning, TVision>,
): void {
  startProbe(tasks.probeTools, tasks.onTools, tasks.onToolsError ?? tasks.onError);
  startProbe(tasks.probeResponses, tasks.onResponses, tasks.onResponsesError ?? tasks.onError);
  if (tasks.onReasoning)
    startProbe(tasks.probeReasoning, tasks.onReasoning, tasks.onReasoningError ?? tasks.onError);
  if (tasks.onVision)
    startProbe(tasks.probeVision, tasks.onVision, tasks.onVisionError ?? tasks.onError);
}

function startProbe<TResult>(
  probe: (() => Promise<TResult>) | undefined,
  publish: (result: TResult) => void | Promise<void>,
  onError: ((error: unknown) => void) | undefined,
): void {
  if (!probe) return;
  void probe()
    .then(publish)
    .catch(onError ?? (() => undefined));
}
