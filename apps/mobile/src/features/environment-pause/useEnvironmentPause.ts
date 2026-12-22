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
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";

import { alert, confirm } from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { useServerConfigs } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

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

export function useEnvironmentPaused(environmentId: EnvironmentId): boolean {
  return useServerConfigs().get(environmentId)?.hostAdmission?.environmentPause !== undefined;
}

/** Pauses after asking, resumes at once. */
export function useSetEnvironmentPaused() {
  const gt = useGT();
  const m = useMessages();
  const setPaused = useAtomCommand(serverEnvironment.setEnvironmentPaused, {
    reportFailure: false,
  });
  const apply = async (target: EnvironmentPauseTarget, paused: boolean) => {
    const result = await setPaused({ environmentId: target.environmentId, input: { paused } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      alert(
        paused ? gt`Could not pause the environment` : gt`Could not resume the environment`,
        error instanceof Error ? error.message : undefined,
      );
    }
  };
  return (target: EnvironmentPauseTarget, paused: boolean) => {
    if (!paused) {
      void apply(target, false);
      return;
    }
    const running = countRunningTurns(
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      target.environmentId,
    );
    void confirm({
      title: gt`Pause ${{ environment: target.label }}?`,
      message: environmentPauseConfirmation(running, m),
      confirmText: gt({ context: "action" })`Pause`,
      destructive: true,
      onConfirm: () => void apply(target, true),
    });
  };
}
