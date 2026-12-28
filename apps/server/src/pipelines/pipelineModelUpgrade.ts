import type { PipelineStep } from "@t3tools/contracts/pipeline";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { normalizeSelectionOptions } from "@t3tools/shared/model";
import { parseClaudeModel } from "@t3tools/shared/pipelineStarters";

type ServerProviderModel = ServerProvider["models"][number];

export interface LatestClaudeModel {
  readonly instanceId: ProviderInstanceId;
  readonly family: string;
  readonly model: ServerProviderModel;
}

/**
 * The newest model of each Claude family every instance can run now. The model catalog gives it the
 * bare family alias (`opus`), and lists only models the installed Claude Code supports.
 */
export const latestClaudeModels = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<LatestClaudeModel> =>
  providers.flatMap((provider) => {
    if (provider.driver !== "claudeAgent" || !provider.enabled) return [];
    return provider.models.flatMap((model) => {
      const family = parseClaudeModel(model.slug)?.family;
      return !model.isCustom && family !== undefined && model.aliases?.includes(family)
        ? [{ instanceId: provider.instanceId, family, model }]
        : [];
    });
  });

/** Moves steps on an older model of the family to `latest`, or null when there are none. */
export const upgradeStepModels = (
  steps: ReadonlyArray<PipelineStep>,
  { instanceId, family, model }: LatestClaudeModel,
): ReadonlyArray<PipelineStep> | null => {
  const [major, minor] = parseClaudeModel(model.slug)!.version;
  let changed = false;
  const upgraded = steps.map((step) => {
    const current = parseClaudeModel(step.modelSelection.model);
    if (step.modelSelection.instanceId !== instanceId || current?.family !== family) return step;
    const [currentMajor, currentMinor] = current.version;
    if (currentMajor > major || (currentMajor === major && currentMinor >= minor)) return step;
    changed = true;
    return {
      ...step,
      modelSelection: normalizeSelectionOptions(
        { ...step.modelSelection, model: model.slug },
        "claudeAgent",
        model.capabilities,
      ),
    };
  });
  return changed ? upgraded : null;
};
