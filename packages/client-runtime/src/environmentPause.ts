import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import { mSource, msg, part, plural, type M } from "gt-i18n";

import type { EnvironmentThreadShell } from "./state/models.ts";

export interface EnvironmentPauseTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly paused: boolean;
}

/** The environments that can be paused; servers without the capability are left out. */
export function environmentPauseTargets(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connected: boolean;
    readonly config: Pick<ServerConfig, "environment" | "hostAdmission"> | null | undefined;
  }>,
): ReadonlyArray<EnvironmentPauseTarget> {
  return environments.flatMap(({ environmentId, label, connected, config }) =>
    config?.environment.capabilities.environmentPause === true
      ? [
          {
            environmentId,
            label,
            connected,
            paused: config.hostAdmission?.environmentPause !== undefined,
          },
        ]
      : [],
  );
}

/** Turns a pause would stop mid-way. */
export function countRunningTurns(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "runtime">>,
  environmentId: EnvironmentId,
): number {
  return threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      (thread.runtime?.status === "starting" ||
        thread.runtime?.status === "running" ||
        thread.runtime?.status === "waiting"),
  ).length;
}

export function environmentPauseConfirmation(runningTurns: number, resolve: M = mSource): string {
  return runningTurns === 0
    ? resolve(msg`No turn is running. Nothing starts until you resume.`)
    : resolve(
        msg`${plural({ count: runningTurns }, { one: part`${{ count: runningTurns }} running turn is stopped mid-turn.`, other: part`${{ count: runningTurns }} running turns are stopped mid-turn.` })} Nothing starts until you resume.`,
      );
}
