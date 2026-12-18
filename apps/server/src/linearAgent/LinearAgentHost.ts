/**
 * The Linear agent's host seam: the shared issue-agent host, configured for Linear. Chats may run
 * on linked environments the user picked; a session's row remembers which one, and every later
 * call for its thread goes there. Pipelines always run on this host.
 */
import { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  type HostEvent,
  IssueAgentHostError,
  makeIssueAgentHost,
  type IssueAgentHostApi,
} from "../issueAgent/IssueAgentHost.ts";
import { makeRemoteIssueAgentHost } from "../issueAgent/RemoteIssueAgentHost.ts";
import * as LinearAgentStore from "./LinearAgentStore.ts";
import { readMachineIds } from "./machines.ts";
import { policyBlock } from "./LinearAgentService.ts";
import { MIRRORED_ITEM_TYPES } from "./threadMirror.ts";

export type {
  HostEvent,
  HostIssueLink,
  HostLaunchRequest,
  HostProject,
  HostThreadSnapshot,
} from "../issueAgent/IssueAgentHost.ts";

export const LinearAgentHostError = IssueAgentHostError;
export type LinearAgentHostError = IssueAgentHostError;

export class LinearAgentHost extends Context.Service<LinearAgentHost, IssueAgentHostApi>()(
  "t3/linearAgent/LinearAgentHost",
) {}

const host = {
  tracker: "linear",
  host: "linear.app",
  commandPrefix: "linear-agent",
  stopReason: "Stopped from Linear",
  cancelQueuedOnStop: false,
  linkSource: "linear-agent",
  displayTitle: "Linear",
  mirroredItemTypes: MIRRORED_ITEM_TYPES,
  policyDenied: (policy) => policyBlock(policy)?.organization,
} satisfies Parameters<typeof makeIssueAgentHost>[0];

const make = Effect.gen(function* () {
  const local = yield* makeIssueAgentHost(host);
  const remote = yield* makeRemoteIssueAgentHost(host);
  const store = yield* LinearAgentStore.LinearAgentStore;
  const scope = yield* Scope.Scope;

  const isoNow = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const pin = (sessionId: string, environmentId: EnvironmentId | null) =>
    Effect.flatMap(isoNow, (now) => store.updateSession(sessionId, { environmentId }, now));

  const environmentOf = (threadId: string) =>
    store
      .findByThread(threadId)
      .pipe(
        Effect.map((session) =>
          session?.environmentId == null ? null : EnvironmentId.make(session.environmentId),
        ),
      );

  const routed =
    <Args extends ReadonlyArray<unknown>, A, E>(
      threadIdOf: (...args: Args) => string,
      onLocal: (...args: Args) => Effect.Effect<A, E>,
      onRemote: (environmentId: EnvironmentId, ...args: Args) => Effect.Effect<A, E>,
    ) =>
    (...args: Args): Effect.Effect<A, E> =>
      Effect.flatMap(environmentOf(threadIdOf(...args)), (environmentId) =>
        environmentId === null ? onLocal(...args) : onRemote(environmentId, ...args),
      );

  /** This host and the picked machines that can run a chat now, least busy first. */
  const candidates = Effect.fn("LinearAgentHost.candidates")(function* (
    sessionCountedHere: boolean,
  ) {
    const picked = yield* readMachineIds(store);
    if (picked.length === 0) return [null];
    const listed = yield* remote.machines.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not list linked environments", { cause: error.message }).pipe(
          Effect.as([]),
        ),
      ),
    );
    const counts = yield* store.activeCounts;
    const usable = listed.filter(
      (link) =>
        picked.includes(link.environmentId) &&
        link.status === "reachable" &&
        link.access === "full-access",
    );
    const ranked: ReadonlyArray<{ readonly id: EnvironmentId | null; readonly load: number }> = [
      // The session being launched is already counted as working here.
      { id: null, load: (counts.get(null) ?? 0) - (sessionCountedHere ? 1 : 0) },
      ...usable.map((link) => ({
        id: link.environmentId,
        load: counts.get(link.environmentId) ?? 0,
      })),
    ];
    // Stable: this host wins a tie.
    return ranked.toSorted((a, b) => a.load - b.load).map((entry) => entry.id);
  });

  const launchChat: IssueAgentHostApi["launchChat"] = Effect.fn("LinearAgentHost.launchChat")(
    function* (request) {
      const session = yield* store.getSession(request.sessionId);
      // A redelivered webhook resumes on the machine the first launch went to.
      const order =
        session?.environmentId != null
          ? [EnvironmentId.make(session.environmentId)]
          : yield* candidates(
              session !== null &&
                (session.state === "working" || session.state === "awaiting-input"),
            );
      for (const environmentId of order) {
        if (environmentId === null) break;
        const project = yield* remote.resolveProject(environmentId, request.projectId).pipe(
          Effect.catch((error) =>
            Effect.logWarning("A linked environment cannot take this chat", {
              environmentId,
              cause: error.message,
            }).pipe(Effect.as(null)),
          ),
        );
        if (project === null) continue;
        yield* pin(request.sessionId, environmentId);
        return yield* remote
          .launchChat(environmentId, project, request)
          .pipe(Effect.tapError(() => pin(request.sessionId, null)));
      }
      if (session?.environmentId != null) yield* pin(request.sessionId, null);
      return yield* local.launchChat(request);
    },
  );

  // Changes of the chats running elsewhere, followed while their sessions are active.
  const remoteEvents = yield* PubSub.unbounded<HostEvent>();
  const watchers = new Map<string, Fiber.Fiber<void>>();
  const syncWatchers = Effect.gen(function* () {
    const active = yield* store.listSessions({ activeOnly: true, limit: 1_000 });
    const wanted = new Map<string, EnvironmentId>();
    for (const session of active) {
      if (session.environmentId == null || session.threadId === null) continue;
      wanted.set(session.threadId, EnvironmentId.make(session.environmentId));
    }
    for (const [threadId, fiber] of watchers) {
      if (wanted.has(threadId)) continue;
      watchers.delete(threadId);
      yield* Fiber.interrupt(fiber);
    }
    for (const [threadId, environmentId] of wanted) {
      if (watchers.has(threadId)) continue;
      const fiber = yield* remote.threadEvents(environmentId, threadId).pipe(
        Stream.runForEach((event) => PubSub.publish(remoteEvents, event)),
        Effect.forkIn(scope),
      );
      watchers.set(threadId, fiber);
    }
  });
  const startLock = yield* Semaphore.make(1);
  let watching = false;
  const startWatching = startLock.withPermits(1)(
    Effect.gen(function* () {
      if (watching) return;
      watching = true;
      const changes = yield* store.subscribeSessionChanges.pipe(Scope.provide(scope));
      yield* syncWatchers;
      yield* Stream.fromSubscription(changes).pipe(
        Stream.mapEffect(() => syncWatchers),
        Stream.runDrain,
        Effect.forkIn(scope),
      );
    }),
  );

  const events: IssueAgentHostApi["events"] = Stream.unwrap(
    startWatching.pipe(Effect.as(Stream.merge(local.events, Stream.fromPubSub(remoteEvents)))),
  );

  return {
    ...local,
    launchChat,
    // An issue link there would need the tracker there; the session row ties the thread instead.
    linkThread: routed(
      (input) => input.threadId,
      local.linkThread,
      () => Effect.void,
    ),
    sendMessage: routed(
      (input) => input.threadId,
      local.sendMessage,
      (environmentId, input) => remote.sendMessage(environmentId, input.threadId, input.text),
    ),
    interrupt: routed((threadId) => threadId, local.interrupt, remote.interrupt),
    respondApproval: routed(
      (input) => input.threadId,
      local.respondApproval,
      (environmentId) => remote.respondApproval(environmentId),
    ),
    respondInput: routed((input) => input.threadId, local.respondInput, remote.respondInput),
    openUrl: routed((threadId) => threadId, local.openUrl, remote.openUrl),
    readThread: routed(
      (threadId) => threadId,
      local.readThread,
      (environmentId, threadId, _issueIdentifier, itemsFor) =>
        remote.readThread(environmentId, threadId, itemsFor),
    ),
    threadLinks: routed((threadId) => threadId, local.threadLinks, remote.threadLinks),
    events,
  } satisfies IssueAgentHostApi;
});

/**
 * Needs IssueLaunchService, ThreadLaunchService, ThreadManagementService, OrchestratorV2,
 * PipelineService, ProjectService, IssueTrackerBindingsRepository, ManagedPolicy,
 * ServerSettingsService, ProviderRegistry, ServerEnvironmentIdentity, LinearAgentStore, PeerLinks,
 * PeerMcpClient, PeerThreadRelay, RepositoryIdentityResolver and PublicAccess.
 */
export const layer = Layer.effect(LinearAgentHost, make.pipe(Effect.map(LinearAgentHost.of)));
