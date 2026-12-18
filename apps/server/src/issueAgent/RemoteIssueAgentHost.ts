/**
 * An issue agent's chats on a linked environment. Every call is one the linked environment already
 * serves to linked agents (`t3_thread_launch`, `t3_thread_send`, …) or to clients (its thread
 * stream), so nothing here needs a newer peer than linking does.
 */
import {
  type EnvironmentId,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadSendResult,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type PeerLinkSummary,
  ProjectId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../peer/PeerThreadRelay.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PublicAccess from "../publicAccess/PublicAccess.ts";
import {
  type HostEvent,
  type HostLaunchRequest,
  type HostThreadSnapshot,
  hostError,
  type IssueAgentHostError,
  toHostEvent,
  toHostLinks,
} from "./IssueAgentHost.ts";

/** Events of one remote thread are batched this long: each batch costs the mirror a snapshot. */
const EVENT_BATCH = Duration.seconds(2);
const SNAPSHOT_TIMEOUT = Duration.seconds(30);

export interface RemoteIssueAgentHostConfig {
  readonly commandPrefix: string;
  readonly stopReason: string;
  readonly cancelQueuedOnStop: boolean;
  readonly mirroredItemTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]>;
}

const failed =
  (what: string) =>
  <E extends { readonly message: string }>(error: E) =>
    hostError(`${what}: ${error.message}`);

/** Where a repository missing there is cloned: the same place under its home as here. */
export const cloneDestination = (path: Path.Path, home: string, workspaceRoot: string) => {
  const relative = path.relative(home, workspaceRoot);
  const inside = relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  return `~/${(inside ? relative : path.basename(workspaceRoot)).split(path.sep).join("/")}`;
};

/**
 * Needs PeerLinks, PeerMcpClient, PeerThreadRelay, ProjectService, RepositoryIdentityResolver,
 * PublicAccess and ServerEnvironment.
 */
export const makeRemoteIssueAgentHost = Effect.fn("RemoteIssueAgentHost.make")(function* (
  config: RemoteIssueAgentHostConfig,
) {
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const relay = yield* PeerThreadRelay.PeerThreadRelay;
  const projects = yield* ProjectService.ProjectService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const resolveBase = (yield* PublicAccess.PublicAccess).resolveUrl;
  const here = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const home = yield* HostProcess.HomeDirectory;
  const path = yield* Path.Path;
  // Two sessions for one repository must not both clone it into the same folder there.
  const cloneLock = yield* KeyedLock.make<string>();

  // Arguments go as plain JSON (ids are strings), so they need no encoding; the peer validates them.
  const callAs = Effect.fn("RemoteIssueAgentHost.call")(function* <A>(input: {
    readonly environmentId: EnvironmentId;
    readonly tool: string;
    readonly success: Schema.Top;
    readonly params: Record<string, unknown>;
    readonly runtimeMode?: RuntimeMode | null | undefined;
  }) {
    return yield* peers
      .call({
        environmentId: input.environmentId,
        tool: input.tool,
        arguments: input.params,
        // The link's own access is the ceiling there; this only narrows it to the route's mode.
        limits: { runtimeMode: input.runtimeMode ?? "full-access", interactionMode: "default" },
        success: input.success as Schema.Decoder<A>,
      })
      .pipe(Effect.mapError(failed(`${input.tool} failed there`)));
  });

  const callTool = <T extends Tool.Any>(
    tool: T,
    environmentId: EnvironmentId,
    params: Record<string, unknown>,
    runtimeMode?: RuntimeMode | null,
  ): Effect.Effect<Tool.Success<T>, IssueAgentHostError> =>
    callAs<Tool.Success<T>>({
      environmentId,
      tool: tool.name,
      success: tool.successSchema,
      params,
      runtimeMode,
    });

  /** Linked environments, with whether each answers now. */
  const machines: Effect.Effect<
    ReadonlyArray<PeerLinkSummary>,
    IssueAgentHostError
  > = links.list.pipe(Effect.mapError(failed("Could not list linked environments")));

  const listRemoteProjects = Effect.fn("RemoteIssueAgentHost.listRemoteProjects")(function* (
    environmentId: EnvironmentId,
  ) {
    const found: Array<
      Tool.Success<typeof ProjectToolkit.tools.t3_project_list>["projects"][number]
    > = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: Tool.Success<typeof ProjectToolkit.tools.t3_project_list> = yield* callTool(
        ProjectToolkit.tools.t3_project_list,
        environmentId,
        { cursor, limit: 100 },
      );
      found.push(...page.projects);
      cursor = page.nextCursor;
    }
    return found;
  });

  /** The project there with this project's repository, cloned and registered when missing. */
  const resolveProject = Effect.fn("RemoteIssueAgentHost.resolveProject")(function* (
    environmentId: EnvironmentId,
    localProjectId: string,
  ) {
    const project = yield* projects
      .getById(ProjectId.make(localProjectId))
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(project)) return yield* hostError(`Project ${localProjectId} was not found.`);
    const identity = yield* identities.resolve(project.value.workspaceRoot);
    if (identity === null) {
      return yield* hostError(
        `${project.value.title} has no Git remote, so it cannot run on another machine.`,
      );
    }
    const key = identity.canonicalKey;
    return yield* cloneLock.withLock(
      `${environmentId}\n${key}`,
      Effect.gen(function* () {
        const existing = (yield* listRemoteProjects(environmentId)).filter(
          (candidate) => candidate.repositoryIdentity?.canonicalKey === key,
        );
        if (existing[0] !== undefined) return existing[0].id as string;
        const cloned = yield* callTool(ProjectToolkit.tools.t3_project_clone, environmentId, {
          remoteUrl: identity.locator.remoteUrl,
          destinationPath: cloneDestination(path, home, project.value.workspaceRoot),
        });
        const created = yield* callTool(ProjectToolkit.tools.t3_project_create, environmentId, {
          title: project.value.title,
          workspaceRoot: cloned.cwd,
        });
        yield* Effect.logInfo("Cloned a project on a linked environment for an issue agent", {
          environmentId,
          repository: key,
        });
        return created.id as string;
      }),
    );
  });

  const launchChat = Effect.fn("RemoteIssueAgentHost.launchChat")(function* (
    environmentId: EnvironmentId,
    remoteProjectId: string,
    request: HostLaunchRequest,
  ) {
    const launch = (branch: string) =>
      callTool(
        ProjectToolkit.tools.t3_thread_launch,
        environmentId,
        {
          projectId: remoteProjectId,
          title: `${request.issue.identifier}: ${request.issue.title}`.slice(0, 512),
          message: request.prompt,
          ...(request.runtimeMode === null ? {} : { runtimeMode: request.runtimeMode }),
          workspaceStrategy: { type: "worktree", ...(branch === "" ? {} : { branch }) },
          clientRequestId: `${config.commandPrefix}:launch:${request.sessionId}${branch === "" ? ":nobranch" : ""}`,
        },
        request.runtimeMode,
      );
    // A worktree there cannot take a branch that is already checked out, and the MCP launch has no
    // free-name option, so a taken branch falls back to the default name.
    const result = yield* launch(request.issue.branchName).pipe(
      Effect.catch((error) =>
        request.issue.branchName === ""
          ? Effect.fail(error)
          : Effect.logInfo("Retrying a remote launch without the issue branch", {
              cause: error.message,
            }).pipe(Effect.andThen(launch(""))),
      ),
    );
    return { threadId: result.threadId as string };
  });

  const sendMessage = (environmentId: EnvironmentId, threadId: string, text: string) =>
    callAs<OrchestratorMcpThreadSendResult>({
      environmentId,
      tool: "t3_thread_send",
      success: OrchestratorMcpThreadSendResult,
      params: { threadId: ThreadId.make(threadId), message: text, mode: "auto" },
    }).pipe(Effect.asVoid);

  const interrupt = (environmentId: EnvironmentId, threadId: string) =>
    callAs<OrchestratorMcpThreadInterruptResult>({
      environmentId,
      tool: "t3_thread_interrupt",
      success: OrchestratorMcpThreadInterruptResult,
      params: {
        threadId: ThreadId.make(threadId),
        reason: config.stopReason,
        ...(config.cancelQueuedOnStop ? { stop: true } : {}),
      },
    }).pipe(
      Effect.map((result) => ({
        runId: result.status === "interrupt_requested" ? (result.runId as string | null) : null,
      })),
    );

  const respondInput = (
    environmentId: EnvironmentId,
    input: {
      readonly threadId: string;
      readonly requestId: string;
      readonly questionId: string | undefined;
      readonly answer: string;
    },
  ) =>
    callTool(ThreadToolkit.tools.t3_pending_request, environmentId, {
      action: "respond",
      threadId: input.threadId,
      requestId: input.requestId,
      answers: { [input.questionId ?? "answer"]: input.answer },
    }).pipe(Effect.asVoid);

  const labelOf = (environmentId: EnvironmentId) =>
    links.get(environmentId).pipe(
      Effect.map((link) => (Option.isSome(link) ? link.value.label : "the linked machine")),
      Effect.orElseSucceed(() => "the linked machine"),
    );

  // A linked agent cannot approve a permission request there, by design of `t3_pending_request`.
  const respondApproval = Effect.fn("RemoteIssueAgentHost.respondApproval")(function* (
    environmentId: EnvironmentId,
  ) {
    return yield* hostError(
      `This chat runs on ${yield* labelOf(environmentId)}. Approve the request in J4 Code there.`,
    );
  });

  /** The thread there as its own clients first see it; null when it is gone. */
  const projection = Effect.fn("RemoteIssueAgentHost.projection")(function* (
    environmentId: EnvironmentId,
    threadId: string,
  ) {
    const first = yield* relay.subscribe({ environmentId, threadId: ThreadId.make(threadId) }).pipe(
      Stream.filter((item) => item.kind === "snapshot"),
      Stream.runHead,
      Effect.timeout(SNAPSHOT_TIMEOUT),
      Effect.catchTags({
        PeerLinkThreadReadError: (error) =>
          error.reason === "thread_not_found" ? Effect.succeedNone : Effect.fail(error),
      }),
      Effect.mapError(failed("Could not read the thread there")),
    );
    return Option.isSome(first) && first.value.kind === "snapshot"
      ? (first.value.projection as OrchestrationV2ThreadProjection)
      : null;
  });

  const readThread = Effect.fn("RemoteIssueAgentHost.readThread")(function* (
    environmentId: EnvironmentId,
    threadId: string,
    itemsFor?: (run: OrchestrationV2ThreadProjection["runs"][number]) => boolean,
  ) {
    const found = yield* projection(environmentId, threadId);
    if (found === null) return null;
    const runIds = new Set(
      (itemsFor === undefined ? found.runs : found.runs.filter(itemsFor)).map((run) => run.id),
    );
    const types = new Set<string>(config.mirroredItemTypes);
    return {
      projectId: found.thread.projectId,
      runs: found.runs,
      items: found.turnItems
        .filter((item) => item.runId !== null && runIds.has(item.runId) && types.has(item.type))
        .toSorted((a, b) => a.ordinal - b.ordinal),
      requests: found.runtimeRequests,
      pullRequestUrls: (found.thread.pullRequests ?? []).map((link) => link.url),
      // The thread there is not linked to the issue: the session row is what ties them.
      issueLinked: true,
    } satisfies HostThreadSnapshot;
  });

  const threadLinks = Effect.fn("RemoteIssueAgentHost.threadLinks")(function* (
    environmentId: EnvironmentId,
    threadId: string,
  ) {
    const found = yield* projection(environmentId, threadId);
    return found === null ? null : toHostLinks(found.thread.issues ?? []);
  });

  const openUrl = Effect.fn("RemoteIssueAgentHost.openUrl")(function* (
    environmentId: EnvironmentId,
    threadId: string,
  ) {
    const base = yield* resolveBase;
    if (Option.isNone(base)) return null;
    return `${base.value}/linked/${yield* here.getEnvironmentId}/${environmentId}/${threadId}`;
  });

  /**
   * The thread's changes there, batched, until the caller stops listening. A dropped stream
   * reconnects with backoff; each (re)connect reports a change so the mirror catches up.
   */
  const threadEvents = (environmentId: EnvironmentId, threadId: string): Stream.Stream<HostEvent> =>
    relay.subscribe({ environmentId, threadId: ThreadId.make(threadId) }).pipe(
      Stream.map((item): HostEvent | null =>
        item.kind === "event"
          ? toHostEvent(item.event)
          : item.kind === "snapshot"
            ? { kind: "thread", threadId }
            : null,
      ),
      Stream.filter((event): event is HostEvent => event !== null),
      Stream.groupedWithin(1_000, EVENT_BATCH),
      Stream.flatMap((batch) => {
        let thread = false;
        const kept: Array<HostEvent> = [];
        for (const event of batch) {
          if (event.kind !== "thread") kept.push(event);
          else thread = true;
        }
        return Stream.fromIterable(
          thread ? [...kept, { kind: "thread", threadId } as const] : kept,
        );
      }),
      Stream.retry(
        Schedule.exponential(Duration.seconds(2)).pipe(
          Schedule.modifyDelay(({ duration }) =>
            Effect.succeed(Duration.min(duration, Duration.minutes(1))),
          ),
        ),
      ),
      Stream.catchCause(() => Stream.empty),
    );

  return {
    machines,
    resolveProject,
    launchChat,
    sendMessage,
    interrupt,
    respondInput,
    respondApproval,
    readThread,
    threadLinks,
    openUrl,
    threadEvents,
  };
});

export type RemoteIssueAgentHost = Effect.Success<ReturnType<typeof makeRemoteIssueAgentHost>>;
