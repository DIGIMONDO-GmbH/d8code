/**
 * `t3 hub`: runs on the hub machine and works on its database, whether or not the server is
 * running. A running server reads members and access on every check, and the mode when it starts.
 */
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as HubAccess from "../hub/HubAccess.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import {
  authLocationFlags,
  type CliAuthLocationFlags,
  DurationFromString,
  resolveCliAuthConfig,
} from "./config.ts";
import * as RunningServer from "./runningServer.ts";

const runWithHub = Effect.fn("hub.runWithHub")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: (hub: HubAccess.HubAccess["Service"]) => Effect.Effect<A, E, R>,
  options?: { readonly quietLogs?: boolean },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  return yield* HubAccess.HubAccess.pipe(
    Effect.flatMap(run),
    // A bad name or thread is an expected outcome: print its message, not a stack.
    Effect.catchIf(HubAccess.isHubError, (error) =>
      Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message })),
    ),
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provideMerge(ServerConfig.layer(config)),
        Layer.provide(
          Layer.succeed(References.MinimumLogLevel, options?.quietLogs ? "Error" : config.logLevel),
        ),
      ),
    ),
  );
});

const userError = (userMessage: string) =>
  new CliError.UserError({ cause: userMessage, userMessage });

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);
const ttlFlag = Flag.String("ttl").pipe(
  Flag.withSchema(DurationFromString),
  // Checked before `member add` writes: a zero code is useless, and a huge one has no valid expiry date.
  Flag.filter(
    (ttl) =>
      Duration.isGreaterThan(ttl, Duration.zero) &&
      Duration.isLessThanOrEqualTo(ttl, Duration.days(365)),
    () => "A code's --ttl must be more than zero and at most 365 days.",
  ),
  Flag.withDescription("How long the code works, for example `30m` or `1h`. Default 5 minutes."),
  Flag.optional,
);
const nameArgument = Argument.String("name").pipe(Argument.withDescription("The member's name."));
const threadArgument = Argument.String("thread").pipe(
  Argument.withDescription("Thread ID, as `t3 thread list` shows it."),
  Argument.withSchema(ThreadId),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const print = (json: boolean, value: unknown, text: string) =>
  Console.log(json ? encodeJson(value) : text);

const setMode = (flags: CliAuthLocationFlags, enabled: boolean) =>
  runWithHub(flags, (hub) =>
    Effect.gen(function* () {
      if (enabled) {
        const { document } = yield* ManagedPolicy.ManagedPolicy;
        if (document?.limits?.linkedEnvironments === false) {
          return yield* userError(
            `${document.organization}'s policy turns linked environments off, so this machine cannot be a hub.`,
          );
        }
      }
      yield* hub.setSavedMode(enabled);
      const running = yield* runningServer;
      const applies =
        running === undefined
          ? "It applies when the server next starts."
          : (running.hubMode === true) === enabled
            ? "The running server already uses it."
            : "Restart the server to apply it.";
      yield* Console.log(
        enabled
          ? `Hub mode is on. ${applies}\nA hub starts no agent session and links to no other environment.`
          : `Hub mode is off. ${applies}\nMembers' links read nothing while it is off.`,
      );
    }),
  );

const onCommand = Command.make("on", { ...authLocationFlags }).pipe(
  Command.withDescription("Serve as a team's hub from the next server start."),
  Command.withHandler((flags) => setMode(flags, true)),
);

const offCommand = Command.make("off", { ...authLocationFlags }).pipe(
  Command.withDescription("Stop being a hub from the next server start."),
  Command.withHandler((flags) => setMode(flags, false)),
);

const statusCommand = Command.make("status", { ...authLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("Show the saved setting and whether the running server is a hub."),
  Command.withHandler((flags) =>
    runWithHub(
      flags,
      (hub) =>
        Effect.gen(function* () {
          const enabled = yield* hub.savedMode;
          const running = yield* runningServer;
          const serving = running === undefined ? null : running.hubMode === true;
          const restartNeeded = serving !== null && serving !== enabled;
          yield* print(
            flags.json,
            { enabled, serverHubMode: serving, restartNeeded },
            [
              `Saved setting: ${enabled ? "on" : "off"}`,
              `Running server: ${serving === null ? "none" : `hub mode ${serving ? "on" : "off"}`}`,
              ...(restartNeeded ? ["Restart the server to apply the saved setting."] : []),
            ].join("\n"),
          );
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const runningServer = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return Option.getOrUndefined(yield* readLiveServerRuntimeState(config.serverRuntimeStatePath));
});

const issueCode = Effect.fn("hub.issueCode")(function* (
  hub: HubAccess.HubAccess["Service"],
  name: string,
  flags: {
    readonly ttl: Option.Option<typeof DurationFromString.Type>;
    readonly json: boolean;
  },
) {
  const issued = yield* hub.issueCode(name, Option.getOrUndefined(flags.ttl));
  const expiresAt = DateTime.formatIso(issued.expiresAt);
  const running = yield* runningServer;
  yield* print(
    flags.json,
    { ...issued.member, code: issued.code, expiresAt },
    [
      `Pairing code for ${issued.member.name}: ${issued.code}`,
      `It works once, until ${expiresAt}. They link with it and choose read-only access.`,
      // A server that started before `t3 hub on` rejects every member code.
      ...(running !== undefined && running.hubMode !== true
        ? ["The running server is not a hub yet. Restart it before they use this code."]
        : []),
    ].join("\n"),
  );
});

const requireHubOn = (hub: HubAccess.HubAccess["Service"]) =>
  hub.savedMode.pipe(
    Effect.filterOrFail(
      (enabled) => enabled,
      () => userError("Turn hub mode on first: `t3 hub on`."),
    ),
  );

const memberAddCommand = Command.make("add", {
  ...authLocationFlags,
  name: nameArgument,
  ttl: ttlFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Add a member and print a one-time pairing code for their machine."),
  Command.withHandler((flags) =>
    runWithHub(
      flags,
      (hub) =>
        Effect.gen(function* () {
          yield* requireHubOn(hub);
          const member = yield* hub.addMember(flags.name);
          yield* issueCode(hub, member.name, flags);
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const memberCodeCommand = Command.make("code", {
  ...authLocationFlags,
  name: nameArgument,
  ttl: ttlFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Print a new one-time code, to link another machine or link again."),
  Command.withHandler((flags) =>
    runWithHub(
      flags,
      (hub) => requireHubOn(hub).pipe(Effect.andThen(issueCode(hub, flags.name, flags))),
      { quietLogs: flags.json },
    ),
  ),
);

const memberListCommand = Command.make("list", { ...authLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List members, their linked machines and when each link ends."),
  Command.withHandler((flags) =>
    runWithHub(
      flags,
      (hub) =>
        Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* auth.listSessions();
          const members = (yield* hub.listMembers).map((member) => ({
            name: member.name,
            links: sessions
              .filter((session) => member.sessionIds.includes(session.sessionId))
              .map((session) => ({
                sessionId: session.sessionId,
                machine: EnvironmentAuth.clientSessionLabel(session.client),
                expiresAt: DateTime.formatIso(session.expiresAt),
              })),
          }));
          yield* print(
            flags.json,
            members,
            members.length === 0
              ? "No members."
              : members
                  .flatMap((member) => [
                    member.name,
                    ...(member.links.length === 0
                      ? ["  not linked"]
                      : member.links.map(
                          (link) => `  ${link.machine}, link ends ${link.expiresAt}`,
                        )),
                  ])
                  .join("\n"),
          );
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const memberRemoveCommand = Command.make("remove", {
  ...authLocationFlags,
  name: nameArgument,
}).pipe(
  Command.withDescription("Remove a member, their thread access, unused codes and links."),
  Command.withHandler((flags) =>
    runWithHub(flags, (hub) =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const removed = yield* hub.removeMember(flags.name);
        // Without their member these sessions read nothing; ending them keeps the lists tidy.
        const ended =
          removed.sessionIds.length === 0 ||
          (yield* RunningServer.changeState({
            scopes: [AuthAccessWriteScope],
            viaServer: (client) =>
              Effect.forEach(
                removed.sessionIds,
                (sessionId) => client.auth.revokeClient({ headers: {}, payload: { sessionId } }),
                { discard: true },
              ),
            locally: Effect.forEach(removed.sessionIds, auth.revokeClient, { discard: true }),
          }).pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("Could not end a removed member's links.", { cause }).pipe(
                Effect.as(false),
              ),
            ),
          ));
        yield* Console.log(
          ended
            ? `Removed ${removed.name}.`
            : `Removed ${removed.name}. Their links read nothing any more, but some may still be listed; end them with \`t3 auth session revoke\`.`,
        );
      }),
    ),
  ),
);

const memberCommand = Command.make("member").pipe(
  Command.withDescription("Manage the hub's members."),
  Command.withSubcommands([
    memberAddCommand,
    memberCodeCommand,
    memberListCommand,
    memberRemoveCommand,
  ]),
);

const accessSetCommand = Command.make("set", {
  ...authLocationFlags,
  thread: threadArgument,
  member: nameArgument,
  role: Flag.Literals("role", HubAccess.HubRole.literals).pipe(
    Flag.withDescription("Every role can read; a thread has at most one owner."),
  ),
}).pipe(
  Command.withDescription("Give a member access to a thread, or change their role."),
  Command.withHandler((flags) =>
    runWithHub(flags, (hub) =>
      hub
        .setAccess(flags.thread, flags.member, flags.role)
        .pipe(
          Effect.flatMap((member) =>
            Console.log(`${member.name}'s role on ${flags.thread} is now ${flags.role}.`),
          ),
        ),
    ),
  ),
);

const accessRemoveCommand = Command.make("remove", {
  ...authLocationFlags,
  thread: threadArgument,
  member: nameArgument,
}).pipe(
  Command.withDescription("Remove a member's access to a thread."),
  Command.withHandler((flags) =>
    runWithHub(flags, (hub) =>
      hub
        .removeAccess(flags.thread, flags.member)
        .pipe(
          Effect.flatMap((member) =>
            Console.log(`${member.name} no longer has access to ${flags.thread}.`),
          ),
        ),
    ),
  ),
);

const accessListCommand = Command.make("list", {
  ...authLocationFlags,
  thread: threadArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List who has access to a thread."),
  Command.withHandler((flags) =>
    runWithHub(
      flags,
      (hub) =>
        hub.listAccess(flags.thread).pipe(
          Effect.flatMap((rows) =>
            print(
              flags.json,
              rows.map(({ name, role }) => ({ name, role })),
              rows.length === 0
                ? "No member has access."
                : rows.map((row) => `${row.name}: ${row.role}`).join("\n"),
            ),
          ),
        ),
      { quietLogs: flags.json },
    ),
  ),
);

const accessCommand = Command.make("access").pipe(
  Command.withDescription("Manage who may read a thread."),
  Command.withSubcommands([accessSetCommand, accessRemoveCommand, accessListCommand]),
);

export const hubCommand = Command.make("hub").pipe(
  Command.withDescription(
    "Run this server as a team's hub: members read only the threads they are given.",
  ),
  Command.withSubcommands([onCommand, offCommand, statusCommand, memberCommand, accessCommand]),
);
