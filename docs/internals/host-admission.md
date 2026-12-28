# Host admission

The server decides whether a new run may leave `queued`. Admission is per environment and global across threads, because the thing it protects, the host, is shared by all of them. [`HostAdmission`](../../apps/server/src/orchestration-v2/HostAdmission.ts) owns the decision; `dispatchMessage` and `startNextQueuedRun` in the orchestrator consult it, so every entry point (composer, scheduled tasks, delegated children, wakes, restart continuations) is covered by one rule. A denial queues the run with `admissionWait` and never fails a command.

## Why a global lock and a pump

Dispatch is serialized per thread only, so two threads could both take the last slot. `decide` counts and reserves under one global semaphore. The lock order is always the thread lock first, then the admission lock. The pump takes thread locks one at a time and never holds the admission lock across a thread lock.

Nothing else restarts queued runs in other threads: `handleRunUpdate` only restarts the thread whose run ended. The pump does that. It runs when a run is created or leaves live status, a wait starts or ends, host-capacity settings change, memory pressure changes, or the pacing timer fires. `getHostAdmissionSnapshot` (two indexed queries in one read) returns the live runs and the waiting runs, and the pump starts the oldest first until one is denied. A missed trigger leaves runs queued forever, so add a trigger for any new reason a slot can free.

Oldest first is enforced in `decide`, not only by the pump: a thread's own next run, started by `handleRunUpdate`, would otherwise take a freed slot from an older run on another thread. `decide` counts older waiting runs on other threads against the free slots. A waiting run that cannot start for another reason (a usage limit, a mode ceiling, a held queue) must lose its `admissionWait`, or it would block every newer run.

## Traps

- A slot is reserved when `decide` admits, but the run only counts in the projection once its events commit. `scopedReservations` holds the reservation until the enclosing dispatch finishes, so a concurrent decision cannot miss it.
- Deferred-start runs (thread launch, pipeline steps) are `preparing` while their workspace is made, and count as running. They are admitted at `prepared-run.release`, when the provider turn is about to start, and requeue there if the host is full. Gating at creation would skip workspace preparation.
- `queued-run.start` is the only bypass, and only clients reach it. The MCP queue tool has no start action. It is refused while the environment is paused.
- A message dispatch that consumes a pending fork or merge-back transfer is not gated: the queued path cannot consume those transfers yet. Each transfer admits one turn.
- A message sent to a thread whose earlier run waits on admission queues behind that run, without its own `admissionWait`; it must not start first.
- Decisions made inside the pump must not request another pump. A denial changes nothing until a trigger fires; requesting one would loop while any run waits.
- Startup recovery must not mark admission-queued runs `queueHeld`; a held queue is only released by a user.
- The pump is off until `recoverDelegatedTasks` finishes and again from the start of shutdown. Recovery and the shutdown reconcile write run events that free slots, and a run the pump starts mid-reconcile is cancelled or held. A run left waiting by the previous process has no run event, so recovery requests one pump when it turns the pump on.
- Waits in `t3_thread_wait` and in `delegate_task` or `task_status` with `mode: "wait"` free the caller's slot. The turn can keep working in parallel tool calls while it waits; that is accepted to avoid the parent/child deadlock.
- Pressure is sampled only while pacing is on, because [#27253](https://github.com/pingdotgg/t3code/pull/27253)'s stream samples only while someone listens.

## Environment pause

A pause is not a capacity denial, though it reuses the `capacity` wait reason so older clients still decode the run. It has to stop turns that admission never sees, so it is enforced twice: admission queues new runs, and the effect worker holds provider turn starts, restarts and continuations. Holding the effect rather than failing it is what lets a start that was already under way survive the pause.

- The flag is set before anything is stopped, or a turn slips in between.
- A cut run is `cancelled` with `pausedByEnvironment`, not interrupted. Thread stop would also hold the queue, disarm usage-limit resume and drop pull request watches, all of which must survive. Anything that reacts to a cancelled run (scheduled-task outcomes, agent mirrors, notifications) has to skip a pause-cut one. Pipelines need no check: they wait for the thread, and that wait follows the continuation.
- Nothing reacts to the end of a cut run, so Resume has to pick up what a normal end would: unread steers, delegated results and the queue behind it.
- Resume first places the continuations, then lifts the flag, then pumps the queues. A continuation keeps the age of the run it continues, so the host starts the oldest cut work first. The `resuming` phase is persisted so a crash in between finishes it at startup.
- See [`EnvironmentPause`](../../apps/server/src/environmentPause/EnvironmentPause.ts) and [`EnvironmentPauseState`](../../apps/server/src/environmentPause/EnvironmentPauseState.ts).
