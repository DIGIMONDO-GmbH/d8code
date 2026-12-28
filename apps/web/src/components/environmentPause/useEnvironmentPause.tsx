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
import { useGT, useMessages } from "gt-react";

import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { stackedThreadToast, toastManager } from "../ui/toast";

const environmentPause = createEnvironmentPauseAtoms({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  command: serverEnvironment.setEnvironmentPaused,
});

export function useEnvironmentPauseControls(): ReadonlyArray<EnvironmentPauseControl> {
  return useAtomValue(environmentPause.controlsAtom);
}

/** Pauses after asking, resumes at once. */
export function useSetEnvironmentPaused() {
  const gt = useGT();
  const m = useMessages();
  return async (target: EnvironmentPauseControl, paused: boolean) => {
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
    const result = await environmentPause.setPaused(appAtomRegistry, target.environmentId, paused);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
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
