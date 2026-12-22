import {
  countRunningTurns,
  environmentPauseConfirmation,
  environmentPauseTargets,
  type EnvironmentPauseTarget,
} from "@t3tools/client-runtime/environment-pause";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useServerConfigs } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

export type EnvironmentPauseControl = EnvironmentPauseTarget & {
  /** This client may pause and resume it. */
  readonly canOperate: boolean;
};

export function useEnvironmentPauseControls(): ReadonlyArray<EnvironmentPauseControl> {
  const { environments } = useEnvironments();
  const configs = useServerConfigs();
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  return environmentPauseTargets(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.label,
      connected: environment.connection.phase === "connected",
      config: configs.get(environment.environmentId),
    })),
  ).map((target) => ({ ...target, canOperate: operable.has(target.environmentId) }));
}

/** Pauses after asking, resumes at once. */
export function useSetEnvironmentPaused() {
  const gt = useGT();
  const m = useMessages();
  const setPaused = useAtomCommand(serverEnvironment.setEnvironmentPaused, {
    reportFailure: false,
  });
  return async (target: EnvironmentPauseTarget, paused: boolean) => {
    if (paused) {
      const running = countRunningTurns(
        appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
        target.environmentId,
      );
      const confirmed = await ensureLocalApi().dialogs.confirm(
        `${gt`Pause ${{ environment: target.label }}?`}\n${environmentPauseConfirmation(running, m)}`,
      );
      if (!confirmed) return;
    }
    const result = await setPaused({
      environmentId: target.environmentId,
      input: { paused },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: paused
            ? gt`Could not pause the environment`
            : gt`Could not resume the environment`,
          description: error instanceof Error ? error.message : undefined,
        }),
      );
    }
  };
}
