import { useAtomValue } from "@effect/atom-react";
import { pipelineAwaitingHandoffThreadId } from "@t3tools/client-runtime/pipeline-run-presentation";
import {
  pipelineRunDuringPause,
  possiblyStuckClock,
  threadBackgroundWait,
} from "@t3tools/client-runtime/state/pipeline-nesting";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PipelineRunId } from "@t3tools/contracts/baseSchemas";
import type { PipelineRun, PipelineRunResult } from "@t3tools/contracts/pipeline";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useRef, useState } from "react";

import { useMessages } from "../i18n/messages.ts";
import { useSecondClock } from "../lib/useSecondClock.ts";
import { showAlert } from "../ui/uikit.ts";
import { formatQueryError } from "./forge.ts";
import { serverEnvironment } from "./server.ts";
import { environmentThreadShells } from "./threads.ts";

const SYNC_LOCK_MAX_MS = 5_000;
const NO_SHELL_ATOM = Atom.make(null);

/** A run's live state; subscribed only while something on screen reads it. */
export function usePipelineRun(environmentId: EnvironmentId, runId: PipelineRunId) {
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.pipelineRunLive({ environmentId, input: { runId } }),
  );
  return {
    run: AsyncResult.getOrElse(result, () => null)?.run ?? null,
    error: result._tag === "Failure" ? formatQueryError(result.cause, m) : null,
  };
}

const toMinute = (nowMs: number) => Math.floor(nowMs / 60_000) * 60_000;

/** What the current step's thread waits on after ending its turn without a handoff, and the stuck threshold. */
export function usePipelineStepWait(environmentId: EnvironmentId, run: PipelineRun | null) {
  const childThreadId = pipelineAwaitingHandoffThreadId(run);
  const shell = useAtomValue(
    childThreadId === null
      ? NO_SHELL_ATOM
      : environmentThreadShells.threadShellAtom({ environmentId, threadId: childThreadId }),
  );
  const settings = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings;
  const nowMs = useSecondClock(true, toMinute);
  const clock = possiblyStuckClock(settings, nowMs);
  return {
    wait: threadBackgroundWait(shell, clock),
    waitOf: (step: Parameters<typeof threadBackgroundWait>[0]) => threadBackgroundWait(step, clock),
    afterHours: clock?.afterHours,
  };
}

/** The run as its views show it. Actions and commands keep the raw run. */
export function usePipelineRunDuringPause(environmentId: EnvironmentId, run: PipelineRun | null) {
  const environmentPaused = useAtomValue(serverEnvironment.environmentPausedAtom(environmentId));
  const stepThreadId = run?.steps[run.currentStepIndex]?.childThreadId ?? null;
  const stepHeld = useAtomValue(
    stepThreadId === null
      ? NO_SHELL_ATOM
      : environmentThreadShells.threadShellAtom({ environmentId, threadId: stepThreadId }),
    (shell) => shell?.pausedByEnvironment === true,
  );
  return run === null ? null : pipelineRunDuringPause(run, environmentPaused, stepHeld);
}

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    void showAlert(title, String(squashAtomCommandFailure(result)));
  }
}

/**
 * apps/mobile's usePipelineRunCommands: locks run actions while a command is in flight and until
 * the run subscription shows the run it returned, so a stale view cannot act twice.
 */
export function usePipelineRunCommands(run: PipelineRun | null) {
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [sync, setSync] = useState<{ readonly key: string; readonly updatedAt: string } | null>(
    null,
  );
  const inFlight = useRef(false);
  const busy =
    requestKey ??
    (sync !== null && (run === null || run.updatedAt < sync.updatedAt) ? sync.key : null);

  const perform = async (
    key: string,
    failureTitle: string,
    action: () => Promise<AtomCommandResult<PipelineRunResult, unknown>>,
  ) => {
    if (inFlight.current || busy !== null) return;
    inFlight.current = true;
    setRequestKey(key);
    const result = await action().finally(() => {
      inFlight.current = false;
      setRequestKey(null);
    });
    reportFailure(failureTitle, result);
    if (result._tag === "Success") {
      const updatedAt = result.value.run.updatedAt;
      setSync({ key, updatedAt });
      // A subscription that never catches up must not lock the run for good.
      setTimeout(
        () => setSync((current) => (current?.updatedAt === updatedAt ? null : current)),
        SYNC_LOCK_MAX_MS,
      );
    }
  };
  return { busy, perform };
}
