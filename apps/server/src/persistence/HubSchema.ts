import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Creates the hub tables: the mode, members, their pairing codes and link sessions, and who may
 * read which thread. A fork schema module like `PipelineSchema.ts`, so it runs on every start.
 */
export const ensureHubSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS hub_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS hub_members (
      member_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS hub_member_codes (
      code TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;

  // Rows outlive their member on purpose: a session once bound to a member never again counts as
  // an ordinary link, which may read every thread.
  yield* sql`
    CREATE TABLE IF NOT EXISTS hub_link_sessions (
      session_id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS hub_thread_access (
      thread_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      role TEXT NOT NULL,
      PRIMARY KEY (thread_id, member_id)
    )
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS hub_thread_access_one_owner
    ON hub_thread_access (thread_id) WHERE role = 'owner'
  `;
});
