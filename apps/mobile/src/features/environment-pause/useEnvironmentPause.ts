import { useAtomValue } from "@effect/atom-react";
import {
  countRunningTurns,
  createEnvironmentPauseAtoms,
  environmentPauseConfirmation,
  type EnvironmentPauseControl,
} from "@t3tools/client-runtime/environment-pause";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";

import { alert, confirm } from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";

const environmentPause = createEnvironmentPauseAtoms({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  command: serverEnvironment.setEnvironmentPaused,
});

export function useEnvironmentPauseControls(): ReadonlyArray<EnvironmentPauseControl> {
  return useAtomValue(environmentPause.controlsAtom);
}

export function useEnvironmentPaused(environmentId: EnvironmentId): boolean {
  return useAtomValue(serverEnvironment.environmentPausedAtom(environmentId));
}

/** Pauses after asking, resumes at once. */
export function useSetEnvironmentPaused() {
  const gt = useGT();
  const m = useMessages();
  const apply = async (target: EnvironmentPauseControl, paused: boolean) => {
    const result = await environmentPause.setPaused(appAtomRegistry, target.environmentId, paused);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      alert(
        paused ? gt`Could not pause the environment` : gt`Could not resume the environment`,
        error instanceof Error ? error.message : undefined,
      );
    }
  };
  return (target: EnvironmentPauseControl, paused: boolean) => {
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
      onConfirm: () => void apply(target, true),
    });
  };
}
