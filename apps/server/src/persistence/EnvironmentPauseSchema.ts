import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The fork's environment pause, one row while the environment is paused or resuming. A fork table
 * takes no migration id; see `PipelineSchema.ts`.
 */
export const ensureEnvironmentPauseSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS environment_pause (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      phase TEXT NOT NULL,
      paused_at TEXT NOT NULL
    )
  `;
});
