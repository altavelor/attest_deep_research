import type { SubAgentExecutionPort } from "@application/ports/subAgent";
import { SubAgentExecutionAdapter } from "@application/use-cases/sub-agent";
import type { ApiFormat } from "@core/agent";
import { subAgentAllowedHosts, type ResearchModeWebParameters } from "@core/research";
import { SubAgentRunner, type SubAgentRunnerDeps } from "./SubAgentRunner";
import { subAgentToolContext, type SubAgentToolSources } from "./subAgentToolContext";

export interface SubAgentExecutionOptions {
  runner: SubAgentRunnerDeps;
  sources: SubAgentToolSources;
  web: ResearchModeWebParameters;
  apiFormat?: ApiFormat;
  now: () => Date;
}

/**
 * Builds the child execution of one parent run: a runner with the parent's model configuration is
 * created only when a child run starts, with tools limited by that run's source policy.
 */
export function createSubAgentExecution({
  runner,
  sources,
  web,
  apiFormat,
  now,
}: SubAgentExecutionOptions): SubAgentExecutionPort {
  const label = runner.model;
  return new SubAgentExecutionAdapter({
    selectModel: () => ({
      model: {
        profileId: label,
        providerId: apiFormat ?? "model",
        modelId: label,
        label,
      },
      modelRound: runner.modelRound,
    }),
    createRunner: (modelRound) => new SubAgentRunner({ ...runner, modelRound }),
    toolContext: (request) =>
      subAgentToolContext(
        sources,
        request.sourcePolicy,
        web,
        request.origin,
        subAgentAllowedHosts(request.resources).length > 0,
      ),
    now,
  });
}
