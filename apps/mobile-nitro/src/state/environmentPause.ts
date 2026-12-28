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
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { alert, confirm } from "../ui/uikit.ts";
import { environmentPresentations } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentSession, serverEnvironment } from "./server.ts";
import { environmentThreadShells } from "./threads.ts";

const environmentPause = createEnvironmentPauseAtoms({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  command: serverEnvironment.setEnvironmentPaused,
});
export const environmentPauseControlsAtom = environmentPause.controlsAtom;

export function useEnvironmentPauseControls(): ReadonlyArray<EnvironmentPauseControl> {
  return useAtomValue(environmentPauseControlsAtom);
}

export function useEnvironmentPaused(environmentId: EnvironmentId): boolean {
  return useAtomValue(serverEnvironment.environmentPausedAtom(environmentId));
}

/** Pauses after asking, resumes at once. */
export async function setEnvironmentPaused(
  target: EnvironmentPauseControl,
  paused: boolean,
): Promise<void> {
  if (paused) {
    const running = countRunningTurns(
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      target.environmentId,
    );
    const confirmed = await confirm({
      title: m(msg`Pause ${{ environment: target.label }}?`),
      message: environmentPauseConfirmation(running, m),
      confirmText: m(msg({ context: "action" })`Pause`),
    });
    if (!confirmed) return;
  }
  const result = await environmentPause.setPaused(appAtomRegistry, target.environmentId, paused);
  if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    alert(
      paused
        ? m(msg("Could not pause the environment"))
        : m(msg("Could not resume the environment")),
      error instanceof Error ? error.message : "",
    );
  }
}
