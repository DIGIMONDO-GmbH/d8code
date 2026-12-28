import {
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, part, plural, type M } from "gt-i18n";

import type { EnvironmentPresentation } from "./connection/presentation.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { type AtomCommand, type AtomCommandResult, runAtomCommand } from "./state/runtime.ts";

export interface EnvironmentPauseControl {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly paused: boolean;
  /** This client may pause and resume it. */
  readonly canOperate: boolean;
  /** This client's own pause or resume has not been answered yet. */
  readonly busy: boolean;
}

function sameControls(
  left: ReadonlyArray<EnvironmentPauseControl>,
  right: ReadonlyArray<EnvironmentPauseControl>,
): boolean {
  return (
    left.length === right.length &&
    left.every((control, index) => {
      const other = right[index]!;
      return (
        control.environmentId === other.environmentId &&
        control.label === other.label &&
        control.connected === other.connected &&
        control.paused === other.paused &&
        control.canOperate === other.canOperate &&
        control.busy === other.busy
      );
    })
  );
}

export function createEnvironmentPauseAtoms<SessionError, A, E>(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, SessionError>>;
  readonly command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: { readonly paused: boolean } },
    A,
    E
  >;
}) {
  const busyAtom = Atom.make<ReadonlySet<EnvironmentId>>(new Set<EnvironmentId>()).pipe(
    Atom.keepAlive,
    Atom.withLabel("environment-pause-busy"),
  );
  const canOperate = (session: AsyncResult.AsyncResult<AuthSessionState, SessionError>) =>
    session._tag === "Success" && sessionGrantsScope(session.value, AuthOrchestrationOperateScope);

  /** The environments that can be paused. Keeps its value through config pushes about other things. */
  const controlsAtom = Atom.make((get): ReadonlyArray<EnvironmentPauseControl> => {
    const busy = get(busyAtom);
    return [...get(input.presentationsAtom)].flatMap(([environmentId, presentation]) => {
      const { entry, connection, serverConfig } = presentation;
      return entry.enabled && serverConfig?.environment.capabilities.environmentPause === true
        ? [
            {
              environmentId,
              label: entry.target.label,
              connected: connection.phase === "connected",
              paused: serverConfig.hostAdmission?.environmentPause !== undefined,
              canOperate: canOperate(get(input.sessionStateAtom(environmentId))),
              busy: busy.has(environmentId),
            },
          ]
        : [];
    });
  }).pipe(Atom.withEquality(sameControls), Atom.withLabel("environment-pause-controls"));

  /** Null when this client already waits for an answer about that environment. */
  const setPaused = async (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    paused: boolean,
  ): Promise<AtomCommandResult<A, E> | null> => {
    const busy = registry.get(busyAtom);
    if (busy.has(environmentId)) return null;
    registry.set(busyAtom, new Set([...busy, environmentId]));
    const result = await runAtomCommand(
      registry,
      input.command,
      { environmentId, input: { paused } },
      { reportFailure: false },
    );
    registry.set(
      busyAtom,
      new Set([...registry.get(busyAtom)].filter((candidate) => candidate !== environmentId)),
    );
    return result;
  };

  return { controlsAtom, setPaused };
}

/** Turns a pause would stop mid-way. A provider's own subagents run inside their parent's turn. */
export function countRunningTurns(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "runtime" | "source">>,
  environmentId: EnvironmentId,
): number {
  return threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      !isProviderNativeSubagentThread(thread.source) &&
      (thread.runtime?.status === "starting" ||
        thread.runtime?.status === "running" ||
        thread.runtime?.status === "waiting"),
  ).length;
}

export function environmentPauseConfirmation(runningTurns: number, resolve: M = mSource): string {
  return runningTurns === 0
    ? resolve(
        msg`No turn is running. Background work is stopped, and nothing starts until you resume.`,
      )
    : resolve(
        msg`${plural({ count: runningTurns }, { one: part`${{ count: runningTurns }} running turn is stopped mid-turn, along with background work. Nothing starts until you resume.`, other: part`${{ count: runningTurns }} running turns are stopped mid-turn, along with background work. Nothing starts until you resume.` })}`,
      );
}
