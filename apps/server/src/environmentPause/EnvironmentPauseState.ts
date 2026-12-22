import { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

export interface EnvironmentPauseSnapshot {
  /** "resuming" still holds every turn start while the continuations are queued. */
  readonly phase: "paused" | "resuming";
  readonly pausedAt: string;
}

/** Effects that start a turn, or that would queue one, and so wait in the outbox. */
export const heldEffectTypesFor = (snapshot: EnvironmentPauseSnapshot | null) =>
  snapshot === null
    ? []
    : snapshot.phase === "paused"
      ? (["provider-turn.start", "provider-turn.restart", "provider-runtime.continue"] as const)
      : (["provider-turn.start", "provider-turn.restart"] as const);

/**
 * The environment's durable pause flag. Host admission, the effect worker and recovery read it;
 * `EnvironmentPause` is the only writer.
 */
export class EnvironmentPauseState extends Context.Service<
  EnvironmentPauseState,
  {
    /** Null while the environment runs. */
    readonly current: Effect.Effect<EnvironmentPauseSnapshot | null>;
    readonly set: (snapshot: EnvironmentPauseSnapshot | null) => Effect.Effect<void>;
    readonly changes: Stream.Stream<EnvironmentPauseSnapshot | null>;
    /** The last pause this process saw end, for work that came due during it. */
    readonly lastPause: Effect.Effect<{ readonly from: string; readonly until: string } | null>;
    /** The continuations Resume still has to queue. */
    readonly heldContinuationIds: Effect.Effect<ReadonlyArray<string>>;
    /** Threads whose interrupted work is held for Resume. */
    readonly interruptedThreadIds: Effect.Effect<ReadonlyArray<ThreadId>>;
  }
>()("t3/environmentPause/EnvironmentPauseState") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly phase: string; readonly paused_at: string }>`
    SELECT phase, paused_at FROM environment_pause WHERE id = 1
  `.pipe(Effect.orDie);
  const row = rows[0];
  const state = yield* Ref.make<EnvironmentPauseSnapshot | null>(
    row === undefined
      ? null
      : { phase: row.phase === "resuming" ? "resuming" : "paused", pausedAt: row.paused_at },
  );
  const changes = yield* PubSub.unbounded<EnvironmentPauseSnapshot | null>();
  const lastPause = yield* Ref.make<{ readonly from: string; readonly until: string } | null>(null);

  return EnvironmentPauseState.of({
    current: Ref.get(state),
    set: Effect.fn("EnvironmentPauseState.set")(function* (snapshot) {
      yield* (
        snapshot === null
          ? sql`DELETE FROM environment_pause WHERE id = 1`
          : sql`
              INSERT INTO environment_pause (id, phase, paused_at)
              VALUES (1, ${snapshot.phase}, ${snapshot.pausedAt})
              ON CONFLICT (id) DO UPDATE SET phase = excluded.phase, paused_at = excluded.paused_at
            `
      ).pipe(Effect.orDie);
      const previous = yield* Ref.getAndSet(state, snapshot);
      if (snapshot === null && previous !== null) {
        yield* Ref.set(lastPause, {
          from: previous.pausedAt,
          until: DateTime.formatIso(yield* DateTime.now),
        });
      }
      yield* PubSub.publish(changes, snapshot);
    }),
    changes: Stream.fromPubSub(changes),
    lastPause: Ref.get(lastPause),
    heldContinuationIds: sql<{ readonly effect_id: string }>`
      SELECT effect_id FROM orchestration_v2_effect_outbox
      WHERE status IN ('pending', 'running') AND effect_type = 'provider-runtime.continue'
    `.pipe(
      Effect.map((found) => found.map((entry) => entry.effect_id)),
      Effect.orDie,
    ),
    // A chat the user stopped during the pause keeps its held effect but is not revived. A chat
    // with only a queued message waits too, as does a parent waiting on a held delegated task.
    interruptedThreadIds: sql<{ readonly thread_id: string }>`
      WITH held(thread_id) AS (
        SELECT effect.thread_id
        FROM orchestration_v2_effect_outbox AS effect
        WHERE effect.status IN ('pending', 'running')
          AND effect.effect_type IN ('provider-turn.start', 'provider-runtime.continue')
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items AS item
            WHERE item.run_id = COALESCE(
                json_extract(effect.payload_json, '$.sourceRunId'),
                json_extract(effect.payload_json, '$.runId')
              )
              AND item.type = 'run_interrupt_request'
          )
        UNION
        SELECT run.thread_id
        FROM orchestration_v2_projection_runs AS run
        WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND run.status = 'queued'
          AND json_extract(run.payload_json, '$.queueHeld') IS NOT 1
      )
      SELECT thread_id FROM held
      UNION
      SELECT task.thread_id
      FROM orchestration_v2_projection_subagents AS task
      JOIN held ON held.thread_id = task.child_thread_id
      WHERE task.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
      ORDER BY thread_id
    `.pipe(
      Effect.map((found) => found.map((entry) => ThreadId.make(entry.thread_id))),
      Effect.orDie,
    ),
  });
});

export const layer = Layer.effect(EnvironmentPauseState, make);

/**
 * Reads the running pause, or null. Take it while building a layer, which is when the state is in
 * context; layers built without it never pause.
 */
export const environmentPauseReader = Effect.serviceOption(EnvironmentPauseState).pipe(
  Effect.map((state) =>
    state._tag === "Some"
      ? state.value.current
      : Effect.succeed<EnvironmentPauseSnapshot | null>(null),
  ),
);
