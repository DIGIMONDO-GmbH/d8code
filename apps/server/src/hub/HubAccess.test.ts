/**
 * What a linked machine can reach on a hub, over the real routes: linking with a member's code,
 * then every entry point that accepts a link session, on one SQLite database.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type AuthMcpClientAccess, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import {
  CommandId,
  EventId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
} from "@t3tools/contracts/peerLink";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { encodeThreadHistoryCursor } from "../orchestration-v2/threadHistoryPaging.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as LinkThreadHttp from "../peer/linkThreadHttp.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HubMode from "./HubMode.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { linkThreadStream: true });
const shared = ThreadId.make("thread:shared");
const secret = ThreadId.make("thread:secret");
const absent = ThreadId.make("thread:no-such");

const created = (threadId: ThreadId): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:created:${threadId}`),
  type: "thread.created",
  threadId,
  occurredAt: DateTime.makeUnsafe(0),
  payload: {
    ...idleThreadProjection(liveThreadShell(threadId, { activeRunId: null })).thread,
    guestShare: {
      id: GuestShareId.make("share"),
      host: "box.example",
      createdAt: "1970-01-01T00:00:00.000Z",
      expiresAt: "1970-01-02T00:00:00.000Z",
      guestName: "Guest",
      messages: [
        {
          id: GuestMessageId.make("message"),
          text: "dismissed proposal",
          status: "dismissed",
          submittedAt: "1970-01-01T00:00:00.000Z",
        },
      ],
    },
  },
});

/** A server holding two threads, its link sessions and hub tables in the same database. */
const serve = (hubMode: boolean) =>
  Effect.gen(function* () {
    const database = yield* SqlitePersistence.layerMemory.pipe(
      Layer.provide(NodeServices.layer),
      Layer.build,
    );
    const layerDatabase = Layer.succeedContext(database);
    const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const layerStores = Layer.mergeAll(
      layerDatabase,
      EventStore.layer.pipe(Layer.provide(layerDatabase)),
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layer)),
      OrchestrationEventStore.layer.pipe(Layer.provide(layerDatabase)),
    );
    const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
      { name: "hub-box" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        continuationRequests: Layer.succeed(
          ProviderContinuationRequests.ProviderContinuationRequests,
          { offer: () => Effect.void, take: Effect.never },
        ),
      },
    ).pipe(Layer.provide(layerPlatform));
    const core = yield* ThreadManagement.layer.pipe(
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
      Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
      Layer.provideMerge(layerStores),
      Layer.provide(layerPlatform),
      Layer.build,
      Effect.provideService(HubMode.HubMode, hubMode),
    );
    yield* Context.get(core, EventSink.EventSinkV2).write({
      events: [created(shared), created(secret)],
    });
    const peer = yield* servePeer(box, Layer.empty, LinkThreadHttp.layer, layerDatabase).pipe(
      Effect.provide(core),
      Effect.provideService(HubMode.HubMode, hubMode),
    );
    return { ...peer, threads: Context.get(core, ThreadManagement.ThreadManagementService) };
  });

type Box = Effect.Success<ReturnType<typeof serve>>;

/** Links a new machine to `peer` with `pairingCode`, returning its session's bearer token. */
const linkWith = (peer: Box, pairingCode: string, access: AuthMcpClientAccess = "read-only") =>
  Effect.gen(function* () {
    const machine = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    const links = Context.get(machine, PeerLinks.PeerLinks);
    yield* links.link({ url: peer.url, pairingCode, access });
    const resolved = yield* links.resolve(box.environmentId);
    return { token: resolved.token };
  });

const memberCode = (peer: Box, name: string) =>
  peer.hub.issueCode(name).pipe(Effect.map((issued) => issued.code));

const threadRoutes = (threadId: ThreadId) => [
  `${PEER_LINK_THREAD_STREAM_ROUTE}?thread=${threadId}`,
  `${PEER_LINK_THREAD_HISTORY_ROUTE}?thread=${threadId}&cursor=${encodeThreadHistoryCursor({
    snapshotSequence: 1,
    sourceThreadId: threadId,
    sourceItemId: "item:none" as never,
    position: 0,
  })}`,
  `${PEER_LINK_THREAD_ITEM_ROUTE}?thread=${threadId}&item=item:none`,
];

/** A stream's items, without the heartbeats between them. */
const streamItems = (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter((line) => line.startsWith("data: ")),
  );

const request = (peer: Box, token: string, path: string) =>
  HttpClient.execute(
    HttpClientRequest.get(`${peer.url}${path}`).pipe(HttpClientRequest.bearerToken(token)),
  ).pipe(Effect.provide(FetchHttpClient.layer));

const get = (peer: Box, token: string, path: string) =>
  Effect.gen(function* () {
    const response = yield* request(peer, token, path);
    // A stream stays open: take its first item and hang up, or the server waits for it.
    const body =
      response.status === 200 && path.startsWith(PEER_LINK_THREAD_STREAM_ROUTE)
        ? yield* streamItems(response).pipe(Stream.take(1), Stream.mkString)
        : yield* response.text;
    return { status: response.status, body };
  });

const statuses = (peer: Box, token: string, threadId: ThreadId) =>
  Effect.forEach(threadRoutes(threadId), (path) => get(peer, token, path));

/** `/mcp` and client pairing: the entry points a hub member's link never gets. */
const otherEntryPoints = (peer: Box, token: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const post = (path: string, body: unknown) =>
      client
        .execute(
          HttpClientRequest.post(`${peer.url}${path}`, {
            headers: { accept: "application/json, text/event-stream" },
            body: HttpBody.jsonUnsafe(body),
          }).pipe(HttpClientRequest.bearerToken(token)),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
          ),
        );
    const rpc = (method: string) => post("/mcp", { jsonrpc: "2.0", id: 1, method, params: {} });
    return yield* Effect.all({
      initialize: rpc("initialize"),
      toolsList: rpc("tools/list"),
      toolsCall: rpc("tools/call"),
      resources: rpc("resources/list"),
      subscribe: rpc("events/subscribe"),
      events: rpc("events/stream"),
      clientPairing: post("/api/peer-link/client-pairing", {
        scopes: AuthStandardClientScopes,
        clientLabel: "x",
      }),
      linkPairing: post("/api/peer-link/client-pairing", {
        scopes: [],
        clientLabel: "x",
        link: { access: "full-access" },
      }),
    });
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer));

const expectNothingElse = (peer: Box, token: string) =>
  otherEntryPoints(peer, token).pipe(
    Effect.map((responses) => {
      for (const [name, response] of Object.entries(responses)) {
        expect(response.status, name).toBe(403);
        expect(response.text, name).toContain(
          name.endsWith("Pairing") ? "on a server in hub mode" : "hub_link_refused",
        );
      }
    }),
  );

/** An outside agent, not a link, approving its sign-in with `code`. */
const agentSignIn = (peer: Box, code: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const post = (path: string, body: unknown) =>
      client.execute(
        HttpClientRequest.post(`${peer.url}${path}`, { body: HttpBody.jsonUnsafe(body) }),
      );
    const redirect = "http://localhost/callback";
    const registered = yield* post("/oauth/mcp/register", {
      client_name: "Outside agent",
      redirect_uris: [redirect],
    }).pipe(
      Effect.flatMap(
        HttpClientResponse.schemaBodyJson(Schema.Struct({ client_id: Schema.String })),
      ),
    );
    const response = yield* post("/oauth/mcp/decision", {
      authorization: {
        client_id: registered.client_id,
        redirect_uri: redirect,
        response_type: "code",
        code_challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
        code_challenge_method: "S256",
        resource: `${peer.url}/mcp`,
      },
      decision: { _tag: "pairing-code", access: "read-only", code },
    });
    return { status: response.status, body: yield* response.text };
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer));

const unboundLink = (peer: Box, access: AuthMcpClientAccess) =>
  peer.auth.issueMcpClientSession({
    label: "T3 Code · Laptop",
    access,
    peerLink: true,
    client: { deviceType: "bot" },
  });

it.effect("gives a linked machine only the threads its member was given", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hub = yield* serve(true);
      yield* hub.hub.addMember("Ada");

      // Asking for more than read-only is refused without spending the code.
      const code = yield* memberCode(hub, "ada");
      expect((yield* linkWith(hub, code, "full-access").pipe(Effect.flip)).message).toContain(
        "read-only",
      );
      const ada = yield* linkWith(hub, code);
      expect((yield* linkWith(hub, code).pipe(Effect.flip)).message).toContain("member's code");

      const expiring = yield* hub.hub.issueCode("Ada", Duration.minutes(1));
      yield* TestClock.adjust(Duration.minutes(2));
      expect((yield* linkWith(hub, expiring.code).pipe(Effect.flip)).message).toContain(
        "member's code",
      );
      // An ordinary link would read every thread once hub mode is off, so a hub makes none.
      const ordinary = yield* hub.auth.issuePairingCredential({
        access: "read-only",
        purpose: "peer-link",
      });
      expect((yield* linkWith(hub, ordinary.credential).pipe(Effect.flip)).message).toContain(
        "member's code",
      );

      // Without access, an existing thread and a made-up one answer identically, everywhere.
      const unknown = yield* statuses(hub, ada.token, absent);
      expect(unknown.map((response) => response.status)).toEqual([404, 404, 404]);
      expect(unknown[0]!.body).toContain("thread_not_found");
      expect(yield* statuses(hub, ada.token, shared)).toEqual(unknown);
      yield* expectNothingElse(hub, ada.token);
      for (const access of ["read-only", "full-access"] as const) {
        const unbound = yield* unboundLink(hub, access);
        expect(yield* statuses(hub, unbound.token, shared)).toEqual(unknown);
        yield* expectNothingElse(hub, unbound.token);
      }

      for (const role of ["owner", "member", "follower"] as const) {
        yield* hub.hub.setAccess(shared, "Ada", role);
        const read = yield* statuses(hub, ada.token, shared);
        expect(read.map((response) => response.status)).toEqual([200, 200, 200]);
        expect(yield* statuses(hub, ada.token, secret)).toEqual(unknown);
        yield* expectNothingElse(hub, ada.token);
      }

      // What the operator typed to find a thread, and what a guest wrote, stay on the hub: in the
      // snapshot, a visit, and the whole thread that any later change sends.
      const live = yield* request(hub, ada.token, threadRoutes(shared)[0]!);
      const change = Effect.all([
        hub.threads.dispatch({
          type: "thread.visit",
          commandId: CommandId.make("command:visit"),
          threadId: shared,
          visitedAt: "1970-01-01T00:05:00.000Z",
          opened: true,
          searchQuery: "pay review",
        }),
        hub.threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:rename"),
          threadId: shared,
          title: "Renamed",
        }),
      ]);
      const items = yield* streamItems(live).pipe(
        Stream.tap((item) => (item.includes('"kind":"snapshot"') ? change : Effect.void)),
        Stream.takeUntil((item) => item.includes("Renamed")),
        Stream.mkString,
      );
      const [snapshot] = yield* statuses(hub, ada.token, shared);
      expect(snapshot!.body).toContain('"kind":"snapshot"');
      for (const sent of [items, snapshot!.body]) {
        expect(sent).toContain("lastVisitedAt");
        expect(sent).not.toContain("pay review");
        expect(sent).not.toContain("dismissed proposal");
      }
      expect(items).toContain("thread.visit-recorded");

      // A second machine, and a new code for the same member, reach the same threads.
      const second = yield* linkWith(hub, yield* memberCode(hub, "Ada"));
      for (const token of [ada.token, second.token]) {
        const read = yield* statuses(hub, token, shared);
        expect(read.map((response) => response.status)).toEqual([200, 200, 200]);
      }

      yield* hub.hub.removeAccess(shared, "Ada");
      expect(yield* statuses(hub, ada.token, shared)).toEqual(unknown);

      // A removed member's codes and access are gone, even under the same name again.
      yield* hub.hub.setAccess(shared, "Ada", "owner");
      const unused = yield* memberCode(hub, "Ada");
      yield* hub.hub.removeMember("Ada");
      expect(yield* statuses(hub, second.token, shared)).toEqual(unknown);
      yield* hub.hub.addMember("Ada");
      expect((yield* linkWith(hub, unused).pipe(Effect.flip))._tag).toBe("PeerLinkError");
      expect(yield* statuses(hub, ada.token, shared)).toEqual(unknown);
      expect(yield* hub.hub.listAccess(shared)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("ends an open stream once access, the member or the link is removed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hub = yield* serve(true);
      yield* hub.hub.addMember("Ada");
      const ada = yield* linkWith(hub, yield* memberCode(hub, "Ada"));
      const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

      const revokeLinks = hub.linkedSessions.pipe(
        Effect.flatMap(Effect.forEach((session) => hub.auth.revokeSession(session.sessionId))),
      );
      const removals = [
        hub.hub.removeAccess(shared, "Ada"),
        revokeLinks,
        hub.hub.removeMember("Ada"),
      ];
      let token = ada.token;
      for (const [index, remove] of removals.entries()) {
        yield* hub.hub.setAccess(shared, "Ada", "follower");
        // Revoking ended the link, so the last removal reads over a new one.
        if (index === 2) token = (yield* linkWith(hub, yield* memberCode(hub, "Ada"))).token;
        const response = yield* client.execute(
          HttpClientRequest.get(`${hub.url}${threadRoutes(shared)[0]}`).pipe(
            HttpClientRequest.bearerToken(token),
          ),
        );
        expect(response.status).toBe(200);
        // The first bytes follow the stream's first access check, so its next one is pending.
        const started = yield* Deferred.make<void>();
        const ended = yield* response.stream.pipe(
          Stream.tap(() => Deferred.succeed(started, undefined)),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Deferred.await(started);
        yield* remove;
        yield* TestClock.adjust(Duration.seconds(30));
        yield* Fiber.join(ended);
      }
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("gives a member's link nothing while hub mode is off, and ordinary links as before", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* serve(false);
      const ordinary = yield* unboundLink(server, "read-only");
      const read = yield* statuses(server, ordinary.token, secret);
      expect(read.map((response) => response.status)).toEqual([200, 200, 200]);

      // As a session stays after `t3 hub off` and a restart.
      const member = yield* server.hub.addMember("Ada");
      const bound = yield* unboundLink(server, "read-only");
      yield* server.hub.bindSession(bound.sessionId, member.memberId);
      yield* server.hub.setAccess(shared, "Ada", "owner");
      for (const response of yield* statuses(server, bound.token, shared)) {
        expect(response.status).toBe(403);
        expect(response.body).toContain("hub_link_refused");
      }
      yield* expectNothingElse(server, bound.token);
      // Removing the member never turns its session back into an ordinary link.
      yield* server.hub.removeMember("Ada");
      yield* expectNothingElse(server, bound.token);

      yield* server.hub.addMember("Ada");
      const code = yield* memberCode(server, "Ada");
      expect((yield* linkWith(server, code).pipe(Effect.flip))._tag).toBe("PeerLinkError");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps names unique, one owner per thread, and member codes for links only", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* serve(true);
      const refusal = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      yield* server.hub.addMember("Jürgen");
      yield* server.hub.addMember("Ada");
      expect(yield* refusal(server.hub.addMember("JÜRGEN"))).toContain("already exists");
      expect(yield* refusal(server.hub.setAccess(shared, "Nobody", "member"))).toContain(
        'No member named "Nobody"',
      );
      expect(yield* refusal(server.hub.setAccess(absent, "Ada", "member"))).toContain("No thread");

      yield* server.hub.setAccess(shared, "Jürgen", "owner");
      yield* server.hub.setAccess(shared, "Jürgen", "owner");
      expect(yield* refusal(server.hub.setAccess(shared, "Ada", "owner"))).toContain(
        "Jürgen already owns",
      );
      yield* server.hub.setAccess(shared, "Jürgen", "follower");
      yield* server.hub.setAccess(shared, "Ada", "owner");
      expect((yield* server.hub.listAccess(shared)).map((row) => [row.name, row.role])).toEqual([
        ["Ada", "owner"],
        ["Jürgen", "follower"],
      ]);

      // An outside agent's session is never fenced by member, so its sign-in may not spend the code.
      const code = yield* memberCode(server, "Ada");
      const agent = yield* agentSignIn(server, code);
      expect(agent.status).toBe(400);
      expect(agent.body).toContain("unknown, expired, or already used");
      yield* linkWith(server, code);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses to start an agent or link out from a hub", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hub = yield* serve(true);
      const refused = yield* hub.threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:hub-message"),
          threadId: shared,
          messageId: MessageId.make("message:hub"),
          text: "Do something",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.flip);
      expect(refused.message).toBe(HubMode.HUB_NO_PROVIDER_MESSAGE);

      const linking = yield* layerLinkingEnvironment(box).pipe(
        Layer.build,
        Effect.provideService(HubMode.HubMode, true),
      );
      const error = yield* Context.get(linking, PeerLinks.PeerLinks)
        .link({ url: hub.url, pairingCode: "CODE", access: "read-only" })
        .pipe(Effect.flip);
      expect(error.message).toBe(HubMode.HUB_NO_OUTGOING_LINKS_MESSAGE);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
