/**
 * A hub's members, their pairing codes and link sessions, and who may read which thread.
 *
 * Nothing here is cached: `t3 hub` writes from its own process, and the server must see a removal
 * at its next check.
 */
import {
  type AuthMcpClientAccess,
  type AuthSessionId,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as HubMode from "./HubMode.ts";

export const HubRole = Schema.Literals(["owner", "member", "follower"]);
export type HubRole = typeof HubRole.Type;

/** Long enough to hand the code to the person who links; it works once. */
const DEFAULT_CODE_TTL = Duration.minutes(5);
const MEMBER_NAME_MAX_LENGTH = 100;
const CODE_REJECTION_LIMIT =
  Math.floor(256 / PAIRING_CODE_ALPHABET.length) * PAIRING_CODE_ALPHABET.length;

export class HubError extends Schema.TaggedError<HubError>()("HubError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** A link session asked for something a hub, or a hub member's link, never gets. */
export class HubLinkRefusedError extends Schema.TaggedError<HubLinkRefusedError>()(
  "HubLinkRefusedError",
  {},
) {
  override get message(): string {
    return "This link may only read the threads its member was given, on a server in hub mode.";
  }
}

export interface HubMember {
  readonly memberId: string;
  readonly name: string;
}

export class HubAccess extends Context.Service<
  HubAccess,
  {
    /** The saved setting, which a running server only picks up when it next starts. */
    readonly savedMode: Effect.Effect<boolean, HubError>;
    readonly setSavedMode: (enabled: boolean) => Effect.Effect<void, HubError>;
    readonly addMember: (name: string) => Effect.Effect<HubMember, HubError>;
    readonly listMembers: Effect.Effect<
      ReadonlyArray<HubMember & { readonly sessionIds: ReadonlyArray<string> }>,
      HubError
    >;
    /** Removes the member, their access and codes; returns the link sessions left to revoke. */
    readonly removeMember: (
      name: string,
    ) => Effect.Effect<HubMember & { readonly sessionIds: ReadonlyArray<AuthSessionId> }, HubError>;
    readonly issueCode: (
      name: string,
      ttl?: Duration.Duration,
    ) => Effect.Effect<
      { readonly member: HubMember; readonly code: string; readonly expiresAt: DateTime.Utc },
      HubError
    >;
    /**
     * Spends a member's code for their ID. None when this server is no hub or the code is not a
     * member's. A link asking for more than read-only is refused with the code unspent.
     */
    readonly redeemCode: (
      code: string,
      access: AuthMcpClientAccess,
    ) => Effect.Effect<Option.Option<string>, HubError>;
    /** False when the member is gone, so the session must not be handed out. */
    readonly bindSession: (
      sessionId: AuthSessionId,
      memberId: string,
    ) => Effect.Effect<boolean, HubError>;
    readonly isMemberSession: (sessionId: AuthSessionId) => Effect.Effect<boolean, HubError>;
    /**
     * The one admission for a link session's thread reads. A hub admits a current member to their
     * threads ("denied" otherwise, whether or not the thread exists). Elsewhere ordinary links read
     * every thread, and a member's link is "refused".
     */
    readonly threadRead: (
      sessionId: AuthSessionId,
      threadId: ThreadId,
    ) => Effect.Effect<"allowed" | "denied" | "refused", HubError>;
    readonly setAccess: (
      threadId: ThreadId,
      name: string,
      role: HubRole,
    ) => Effect.Effect<HubMember, HubError>;
    readonly removeAccess: (threadId: ThreadId, name: string) => Effect.Effect<HubMember, HubError>;
    readonly listAccess: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<HubMember & { readonly role: HubRole }>, HubError>;
  }
>()("t3/hub/HubAccess") {}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

const storage = <A, E, R>(
  effect: Effect.Effect<A, E | SqlError.SqlError, R>,
): Effect.Effect<A, Exclude<E, SqlError.SqlError> | HubError, R> =>
  effect.pipe(
    Effect.mapError((error) =>
      SqlError.isSqlError(error)
        ? new HubError({ message: "Could not read or save the hub's data.", cause: error })
        : (error as Exclude<E, SqlError.SqlError>),
    ),
  );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const hubMode = yield* HubMode.HubMode;

  const findMember = (name: string) =>
    sql<{ member_id: string; name: string }>`
      SELECT member_id, name FROM hub_members WHERE name_key = ${nameKey(name.trim())}
    `.pipe(
      storage,
      Effect.flatMap(([row]) =>
        row === undefined
          ? Effect.fail(new HubError({ message: `No member named "${name}".` }))
          : Effect.succeed({ memberId: row.member_id, name: row.name }),
      ),
    );

  // Deleted threads keep their access rows, so those can still be listed and removed.
  const requireThread = (threadId: ThreadId, input: { readonly orAccess: boolean }) =>
    sql`
      SELECT 1 FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
      UNION ALL
      SELECT 1 FROM hub_thread_access
      WHERE thread_id = ${threadId} AND ${input.orAccess ? 1 : 0} = 1
      LIMIT 1
    `.pipe(
      storage,
      Effect.flatMap((rows) =>
        rows.length === 0
          ? Effect.fail(new HubError({ message: `No thread with ID "${threadId}".` }))
          : Effect.void,
      ),
    );

  const sessionMember = (sessionId: AuthSessionId) =>
    sql<{ member_id: string }>`
      SELECT member_id FROM hub_link_sessions WHERE session_id = ${sessionId}
    `.pipe(
      storage,
      Effect.map((rows) => rows[0]?.member_id),
    );

  return HubAccess.of({
    savedMode: HubMode.readSavedHubMode.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      storage,
    ),
    setSavedMode: Effect.fn("HubAccess.setSavedMode")(function* (enabled: boolean) {
      return yield* sql`
        INSERT INTO hub_settings (id, enabled) VALUES (1, ${enabled ? 1 : 0})
        ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled
      `.pipe(Effect.asVoid, storage);
    }),

    addMember: Effect.fn("HubAccess.addMember")(function* (input: string) {
      const name = input.trim();
      if (name.length === 0 || name.length > MEMBER_NAME_MAX_LENGTH) {
        return yield* new HubError({
          message: `A member name needs 1 to ${MEMBER_NAME_MAX_LENGTH} characters.`,
        });
      }
      const memberId = yield* random.uuidV4().pipe(Effect.orDie);
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const inserted = yield* sql`
        INSERT INTO hub_members (member_id, name, name_key, created_at)
        VALUES (${memberId}, ${name}, ${nameKey(name)}, ${createdAt})
        ON CONFLICT (name_key) DO NOTHING
        RETURNING member_id
      `.pipe(storage);
      if (inserted.length === 0) {
        return yield* new HubError({ message: `A member named "${name}" already exists.` });
      }
      return { memberId, name };
    }),

    listMembers: Effect.gen(function* () {
      const members = yield* sql<{ member_id: string; name: string }>`
        SELECT member_id, name FROM hub_members ORDER BY name_key
      `;
      const sessions = yield* sql<{ session_id: string; member_id: string }>`
        SELECT session_id, member_id FROM hub_link_sessions
      `;
      return members.map((member) => ({
        memberId: member.member_id,
        name: member.name,
        sessionIds: sessions.flatMap((session) =>
          session.member_id === member.member_id ? [session.session_id] : [],
        ),
      }));
    }).pipe(storage),

    removeMember: Effect.fn("HubAccess.removeMember")(function* (name: string) {
      const member = yield* findMember(name);
      const sessions = yield* Effect.gen(function* () {
        yield* sql`DELETE FROM hub_members WHERE member_id = ${member.memberId}`;
        yield* sql`DELETE FROM hub_member_codes WHERE member_id = ${member.memberId}`;
        yield* sql`DELETE FROM hub_thread_access WHERE member_id = ${member.memberId}`;
        return yield* sql<{ session_id: string }>`
          SELECT session_id FROM hub_link_sessions WHERE member_id = ${member.memberId}
        `;
      }).pipe(sql.withTransaction, storage);
      return { ...member, sessionIds: sessions.map((row) => row.session_id as AuthSessionId) };
    }),

    issueCode: Effect.fn("HubAccess.issueCode")(function* (name: string, ttl?: Duration.Duration) {
      const member = yield* findMember(name);
      let code = "";
      while (code.length < PAIRING_CODE_LENGTH) {
        const bytes = yield* random.randomBytes(PAIRING_CODE_LENGTH).pipe(Effect.orDie);
        for (const byte of bytes) {
          if (byte < CODE_REJECTION_LIMIT && code.length < PAIRING_CODE_LENGTH) {
            code += PAIRING_CODE_ALPHABET[byte % PAIRING_CODE_ALPHABET.length]!;
          }
        }
      }
      const expiresAt = DateTime.add(yield* DateTime.now, {
        milliseconds: Duration.toMillis(ttl ?? DEFAULT_CODE_TTL),
      });
      yield* sql`
        INSERT INTO hub_member_codes (code, member_id, expires_at)
        VALUES (${code}, ${member.memberId}, ${DateTime.formatIso(expiresAt)})
      `.pipe(storage);
      return { member, code, expiresAt };
    }),

    redeemCode: Effect.fn("HubAccess.redeemCode")(function* (
      input: string,
      access: AuthMcpClientAccess,
    ) {
      if (!hubMode) return Option.none();
      // People type codes in groups, in either case.
      const code = input.replace(/[\s-]/g, "").toUpperCase();
      const now = DateTime.formatIso(yield* DateTime.now);
      const [found] = yield* sql`
        SELECT 1 FROM hub_member_codes WHERE code = ${code} AND expires_at > ${now}
      `.pipe(storage);
      if (found === undefined) return Option.none();
      if (access !== "read-only") {
        return yield* new HubError({
          message:
            "A link to a hub is read-only. Choose read-only access and use this code again; it has not been used.",
        });
      }
      const [spent] = yield* sql<{ member_id: string }>`
        DELETE FROM hub_member_codes WHERE code = ${code} AND expires_at > ${now}
        RETURNING member_id
      `.pipe(storage);
      return Option.fromNullishOr(spent?.member_id);
    }),

    bindSession: Effect.fn("HubAccess.bindSession")(function* (
      sessionId: AuthSessionId,
      memberId: string,
    ) {
      return yield* sql`
        INSERT INTO hub_link_sessions (session_id, member_id)
        SELECT ${sessionId}, member_id FROM hub_members WHERE member_id = ${memberId}
        RETURNING session_id
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        storage,
      );
    }),

    isMemberSession: Effect.fn("HubAccess.isMemberSession")(function* (sessionId: AuthSessionId) {
      return yield* sessionMember(sessionId).pipe(Effect.map((memberId) => memberId !== undefined));
    }),

    threadRead: Effect.fn("HubAccess.threadRead")(function* (
      sessionId: AuthSessionId,
      threadId: ThreadId,
    ) {
      const memberId = yield* sessionMember(sessionId);
      if (!hubMode) return memberId === undefined ? "allowed" : "refused";
      if (memberId === undefined) return "denied";
      const rows = yield* sql`
        SELECT 1 FROM hub_thread_access AS access
        JOIN hub_members AS member ON member.member_id = access.member_id
        WHERE access.thread_id = ${threadId} AND access.member_id = ${memberId}
      `.pipe(storage);
      return rows.length > 0 ? "allowed" : "denied";
    }),

    setAccess: Effect.fn("HubAccess.setAccess")(function* (
      threadId: ThreadId,
      name: string,
      role: HubRole,
    ) {
      yield* requireThread(threadId, { orAccess: false });
      const member = yield* findMember(name);
      yield* Effect.gen(function* () {
        if (role === "owner") {
          const [owner] = yield* sql<{ name: string }>`
            SELECT member.name FROM hub_thread_access AS access
            JOIN hub_members AS member ON member.member_id = access.member_id
            WHERE access.thread_id = ${threadId} AND access.role = 'owner'
              AND access.member_id <> ${member.memberId}
          `;
          if (owner !== undefined) {
            return yield* new HubError({
              message: `${owner.name} already owns this thread. Change their role or remove their access first.`,
            });
          }
        }
        yield* sql`
          INSERT INTO hub_thread_access (thread_id, member_id, role)
          VALUES (${threadId}, ${member.memberId}, ${role})
          ON CONFLICT (thread_id, member_id) DO UPDATE SET role = excluded.role
        `;
      }).pipe(sql.withTransaction, storage);
      return member;
    }),

    removeAccess: Effect.fn("HubAccess.removeAccess")(function* (threadId: ThreadId, name: string) {
      yield* requireThread(threadId, { orAccess: true });
      const member = yield* findMember(name);
      const removed = yield* sql`
        DELETE FROM hub_thread_access
        WHERE thread_id = ${threadId} AND member_id = ${member.memberId}
        RETURNING member_id
      `.pipe(storage);
      if (removed.length === 0) {
        return yield* new HubError({ message: `${member.name} has no access to this thread.` });
      }
      return member;
    }),

    listAccess: Effect.fn("HubAccess.listAccess")(function* (threadId: ThreadId) {
      yield* requireThread(threadId, { orAccess: true });
      const rows = yield* sql<{ member_id: string; name: string; role: HubRole }>`
        SELECT member.member_id, member.name, access.role FROM hub_thread_access AS access
        JOIN hub_members AS member ON member.member_id = access.member_id
        WHERE access.thread_id = ${threadId}
        ORDER BY member.name_key
      `.pipe(storage);
      return rows.map((row) => ({ memberId: row.member_id, name: row.name, role: row.role }));
    }),
  });
});

export const layer = Layer.effect(HubAccess, make);
