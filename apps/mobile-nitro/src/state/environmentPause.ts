import { useAtomValue } from "@effect/atom-react";
import {
  countRunningTurns,
  environmentPauseConfirmation,
  environmentPauseTargets,
  type EnvironmentPauseTarget,
} from "@t3tools/client-runtime/environment-pause";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useMemo } from "react";

import { m } from "../i18n/messages.ts";
import { alert, confirm } from "../ui/uikit.ts";
import { environmentPresentations } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { environmentOperateScopesAtom, environmentServerConfigsAtom } from "./threadList.ts";
import { environmentThreadShells } from "./threads.ts";

export type EnvironmentPauseControl = EnvironmentPauseTarget & {
  /** This client may pause and resume it. */
  readonly canOperate: boolean;
};

export function useEnvironmentPauseControls(): ReadonlyArray<EnvironmentPauseControl> {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const scopes = useAtomValue(environmentOperateScopesAtom);
  // Memoized: Home's list effect depends on the array.
  return useMemo(
    () =>
      environmentPauseTargets(
        [...presentations].map(([environmentId, presentation]) => ({
          environmentId,
          label: presentation.entry.target.label,
          connected: presentation.connection.phase === "connected",
          config: configs.get(environmentId),
        })),
      ).map((target) => ({
        ...target,
        canOperate: scopes.get(target.environmentId)?.canOperate === true,
      })),
    [presentations, configs, scopes],
  );
}

export function useEnvironmentPaused(environmentId: EnvironmentId): boolean {
  return (
    useAtomValue(environmentServerConfigsAtom).get(environmentId)?.hostAdmission
      ?.environmentPause !== undefined
  );
}

/** Pauses after asking, resumes at once. */
export async function setEnvironmentPaused(
  target: EnvironmentPauseTarget,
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
      destructive: true,
    });
    if (!confirmed) return;
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.setEnvironmentPaused,
    { environmentId: target.environmentId, input: { paused } },
    { reportFailure: false },
  );
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    alert(
      paused
        ? m(msg("Could not pause the environment"))
        : m(msg("Could not resume the environment")),
      error instanceof Error ? error.message : "",
    );
  }
}
