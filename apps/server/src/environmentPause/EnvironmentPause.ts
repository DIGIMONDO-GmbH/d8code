import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentPauseError } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as HostAdmission from "../orchestration-v2/HostAdmission.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRuntimeRecovery from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import { forkParked } from "../serverActivation.ts";
import * as EnvironmentPauseState from "./EnvironmentPauseState.ts";

/** A continuation that keeps failing must not keep the environment paused. */
const CONTINUATION_WAIT = "2 minutes";

export class EnvironmentPause extends Context.Service<
  EnvironmentPause,
  {
    /** Pausing stops every turn now; resuming continues them. Both are no-ops when already there. */
    readonly setPaused: (paused: boolean) => Effect.Effect<void, EnvironmentPauseError>;
  }
>()("t3/environmentPause/EnvironmentPause") {}

const make = Effect.gen(function* () {
  const state = yield* EnvironmentPauseState.EnvironmentPauseState;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const admission = yield* HostAdmission.HostAdmission;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);

  const stopThread = (threadId: ThreadId) =>
    threadDispatch.withLock(threadId, recovery.pauseThread(threadId)).pipe(
      // A thread left behind would read as running with no process, and Resume would skip it.
      Effect.retry({ times: 2, schedule: Schedule.spaced("200 millis") }),
      Effect.catchCause((cause) =>
        Effect.logError("Could not stop a thread for the environment pause", { threadId, cause }),
      ),
    );

  const stopThreads = projections
    .getRecoveryThreadIds("runtime")
    .pipe(
      Effect.flatMap((threadIds) =>
        Effect.forEach(threadIds, stopThread, { concurrency: 4, discard: true }),
      ),
    );

  const pause = Effect.gen(function* () {
    const current = yield* state.current;
    // Block new turns before stopping the running ones, so none slips in between.
    if (current?.phase !== "paused") {
      yield* state.set({
        phase: "paused",
        pausedAt: current?.pausedAt ?? DateTime.formatIso(yield* DateTime.now),
      });
    }
    // Clients learn of the pause before runs end, so they do not report them as stopped.
    yield* admission.publishState;
    // A start cut by its process ending would settle its run as failed; interrupted, it is sent again.
    yield* outbox.interruptRunning(["provider-turn.start", "provider-turn.restart"]);
    // Processes go first, so nothing they still report lands on a stopped run.
    yield* sessions.shutdown;
    yield* stopThreads;
    // A start that was already under way may have opened a session meanwhile.
    yield* sessions.shutdown;
    yield* stopThreads;
    yield* admission.publishState;
  });

  const resume = Effect.gen(function* () {
    const current = yield* state.current;
    if (current === null) return;
    // Turns stay held while the continuations take their place at the front of each queue.
    yield* state.set({ ...current, phase: "resuming" });
    yield* outbox.notifyAvailable();
    yield* Effect.forEach(yield* state.heldContinuationIds, outbox.awaitSettled, {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.timeoutOption(CONTINUATION_WAIT));
    // The orchestrator reacts to no run the pause cut, so unread steers and the results of
    // delegated tasks are picked up here, as after a restart. They queue behind the continuations.
    yield* orchestrator.recoverDelegatedTasks;
    yield* state.set(null);
    yield* outbox.notifyAvailable();
    // Messages queued behind a turn the pause cut have no run-end left to start them.
    yield* orchestrator.resumeQueuedRuns;
    yield* admission.requestPump;
  });

  const run = <E>(effect: Effect.Effect<void, E>, message: string) =>
    lock
      .withPermits(1)(effect)
      .pipe(
        Effect.tapCause((cause) => Effect.logError(message, { cause })),
        Effect.mapError(() => new EnvironmentPauseError({ message })),
        // A client that disconnects must not leave the environment half paused.
        Effect.forkIn(scope),
        Effect.flatMap(Fiber.join),
      );

  // A restart in the middle of Resume finishes it.
  yield* forkParked(
    Effect.gen(function* () {
      if ((yield* state.current)?.phase !== "resuming") return;
      yield* run(resume, "Could not finish resuming the environment.");
    }).pipe(Effect.ignore),
  );

  const setPaused = Effect.fn("EnvironmentPause.setPaused")(function* (paused: boolean) {
    yield* paused
      ? run(pause, "Could not pause the environment.")
      : run(resume, "Could not resume the environment.");
  });

  return EnvironmentPause.of({ setPaused });
});

export const layer = Layer.effect(EnvironmentPause, make);
