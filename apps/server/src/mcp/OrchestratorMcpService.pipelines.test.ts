// oxlint-disable t3code/no-mock-soup-in-tests -- the pipeline tools only forward to PipelineService; each test scripts its answers and reads what the service sent it.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  PipelineId,
  PipelineRunId,
  PipelineStepId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  PipelineError,
  type PipelineUpsertInput,
  type PipelineDefinition,
  type PipelineRun,
} from "@t3tools/contracts/pipeline";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PipelineService from "../pipelines/PipelineService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const providerSnapshot = (input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly model?: string;
  readonly enabled?: boolean;
}): ServerProvider => ({
  instanceId: input.instanceId,
  driver: input.driver,
  enabled: input.enabled ?? true,
  installed: input.enabled !== false,
  version: input.enabled === false ? null : "test",
  status: input.enabled === false ? "disabled" : "ready",
  auth: { status: input.enabled === false ? "unknown" : "authenticated" },
  ...(input.enabled === false ? { message: "Provider is disabled in T3 Code settings." } : {}),
  checkedAt: "2026-09-13T00:00:00.000Z",
  models:
    input.model === undefined
      ? []
      : [{ slug: input.model, name: input.model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

describe("OrchestratorMcpService pipelines", () => {
  const projectId = ProjectId.make("project:mcp-test");
  const callerThreadId = ThreadId.make("thread:mcp-pipeline-caller");
  const at = "2026-10-28T10:00:00.000Z";
  const step = (id: string, name: string, runtimeMode: "approval-required" | "full-access") => ({
    id: PipelineStepId.make(id),
    name,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode,
    skills: [],
    promptTemplate: "{{input}}",
    pauseBefore: false,
  });
  const definition: PipelineDefinition = {
    id: PipelineId.make("pipeline:feature-delivery"),
    name: "Feature delivery",
    steps: [step("plan", "Plan", "approval-required"), step("build", "Build", "full-access")],
    promptOptional: false,
    defaultPrompt: "",
    createdAt: at,
    updatedAt: at,
  };
  const run = (overrides: Partial<PipelineRun> = {}): PipelineRun => ({
    id: PipelineRunId.make("pipeline-run:one"),
    pipelineId: definition.id,
    definition: { name: definition.name, steps: definition.steps, defaultPrompt: "" },
    projectId,
    parentThreadId: ThreadId.make("thread:pipeline-parent"),
    input: "Add dark mode",
    attachments: [],
    contextChips: [],
    workspaceStrategy: { type: "root" },
    status: "paused",
    pauseReason: "awaiting_continue",
    pausedByUser: false,
    error: null,
    currentStepIndex: 1,
    steps: [
      {
        index: 0,
        stepId: definition.steps[0]!.id,
        status: "completed",
        attempt: 1,
        childThreadId: ThreadId.make("thread:pipeline-step-0"),
        pauseBefore: false,
        canRestoreWorkspace: false,
        handedOff: false,
        outputPreview: "Plan: add a theme toggle.",
        error: null,
        startedAt: at,
        completedAt: at,
      },
      {
        index: 1,
        stepId: definition.steps[1]!.id,
        status: "pending",
        attempt: 0,
        childThreadId: null,
        pauseBefore: true,
        canRestoreWorkspace: false,
        handedOff: false,
        outputPreview: null,
        error: null,
        startedAt: null,
        completedAt: null,
      },
    ],
    revisions: [],
    createdBy: "agent",
    creationSource: "mcp",
    createdAt: at,
    updatedAt: at,
    completedAt: null,
    ...overrides,
  });

  const codexProvider: ServerProvider = {
    ...providerSnapshot({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
    }),
    models: [
      { slug: "gpt-5", name: "gpt-5", isCustom: false, capabilities: null },
      {
        slug: "gpt-6",
        name: "gpt-6",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ],
  };

  const harness = (
    modes: {
      readonly runtimeMode: "approval-required" | "auto-accept-edits" | "full-access";
      readonly interactionMode: "default" | "plan";
    },
    extra: {
      readonly run?: Partial<PipelineRun>;
      /** Stored runs, newest first; `getRun` reads them by id. */
      readonly runs?: ReadonlyArray<PipelineRun>;
      readonly getRunError?: PipelineError;
      /** Makes `upsert` fail, as for an edit of a pipeline deleted meanwhile. */
      readonly upsertError?: PipelineError;
      readonly checkout?: { readonly worktreePath: string; readonly branch: string };
      /** The commit sha a checkout resolves to, or undefined when git cannot resolve it. */
      readonly resolveCommit?: (cwd: string, revision: string) => string | undefined;
      /** Makes the caller a pipeline thread: a step when `stepId` is set, else the run's parent. */
      readonly pipelineThread?: { readonly runId: PipelineRunId; readonly stepId: string | null };
      /** The thread that launched the caller, as for a task a step delegated. */
      readonly callerParentThreadId?: ThreadId;
      /** Other threads the service reads; any other id reads as the caller. */
      readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
      readonly pipelines?: ReadonlyArray<PipelineDefinition>;
      readonly providers?: ReadonlyArray<ServerProvider>;
      readonly callerModelSelection?: OrchestrationV2ThreadShell["modelSelection"];
    } = {},
  ) => {
    const started: Array<{ input: unknown; options: unknown }> = [];
    const continued: Array<unknown> = [];
    const handedOff: Array<unknown> = [];
    const revised: Array<unknown> = [];
    const escalated: Array<unknown> = [];
    const upserted: Array<PipelineUpsertInput> = [];
    const deleted: Array<unknown> = [];
    const caller = liveThreadShell(callerThreadId, modes);
    const shell = {
      ...caller,
      ...(extra.callerModelSelection === undefined
        ? {}
        : { modelSelection: extra.callerModelSelection }),
      ...extra.checkout,
      ...(extra.pipelineThread === undefined ? {} : { pipeline: extra.pipelineThread }),
      ...(extra.callerParentThreadId === undefined
        ? {}
        : { lineage: { ...caller.lineage, parentThreadId: extra.callerParentThreadId } }),
    };
    const pipelines = Layer.mock(PipelineService.PipelineService)({
      list: () => Effect.succeed({ pipelines: extra.pipelines ?? [definition] }),
      upsert: (input) =>
        extra.upsertError !== undefined
          ? Effect.fail(extra.upsertError)
          : Effect.sync(() => {
              upserted.push(input);
              return {
                pipeline: {
                  id: input.id ?? PipelineId.make(`pipeline:${input.commandId ?? "new"}`),
                  name: input.name,
                  steps: input.steps,
                  promptOptional: input.promptOptional ?? false,
                  defaultPrompt: input.defaultPrompt ?? "",
                  createdAt: at,
                  updatedAt: at,
                },
              };
            }),
      delete: (input) =>
        Effect.sync(() => {
          deleted.push(input);
          return { id: input.id };
        }),
      start: (input, options) =>
        Effect.sync(() => {
          started.push({ input, options });
          return { run: run({ status: "running", pauseReason: null, currentStepIndex: 0 }) };
        }),
      getRun: (runId) =>
        extra.getRunError === undefined
          ? Effect.succeed(
              extra.runs?.find((candidate) => candidate.id === runId) ?? run(extra.run),
            )
          : Effect.fail(extra.getRunError),
      listRunIds: (filter) =>
        Effect.succeed(
          (extra.runs ?? [])
            .filter((candidate) => filter.statuses?.includes(candidate.status) ?? true)
            .map((candidate) => candidate.id),
        ),
      continueRun: (input) =>
        Effect.sync(() => {
          continued.push(input);
          return { run: run({ status: "running", pauseReason: null }) };
        }),
      reviseStep: (input) =>
        Effect.sync(() => {
          revised.push(input);
          return { run: run({ status: "running", pauseReason: null, currentStepIndex: 0 }) };
        }),
      escalateToCoordinator: (input) =>
        Effect.sync(() => {
          escalated.push(input);
          return { runId: input.runId, coordinatorThreadId: ThreadId.make("coordinator-thread") };
        }),
      handoffStep: (input) =>
        Effect.sync(() => {
          handedOff.push(input);
          return { run: run({ status: "running", pauseReason: null }) };
        }),
    });
    const dependencies = Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
        getThreadShell: (threadId) =>
          Effect.succeed(extra.shells?.find((candidate) => candidate.id === threadId) ?? shell),
      }),
      ServerSettings.layerTest(),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed(extra.providers ?? [codexProvider]),
      }),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([ProviderInstanceId.make("codex")]),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getById: () =>
          Effect.succeedSome({
            id: projectId,
            title: "Acme",
            workspaceRoot: "/home/user/acme",
          } as never),
      }),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      Layer.mock(PipelineService.PipelineService)({}),
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      pipelines,
    );
    const scope: McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:mcp-pipeline"),
      requestNamespace: "provider-session:mcp-pipeline",
      thread: {
        threadId: callerThreadId,
        providerSessionId: "provider-session:mcp-pipeline",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };
    return {
      started,
      continued,
      handedOff,
      escalated,
      revised,
      upserted,
      deleted,
      scope,
      layer: OrchestratorMcpService.layer.pipe(
        Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
        Layer.provide(
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            resolveCommit: (input) => {
              const commitSha = extra.resolveCommit?.(input.cwd, input.revision);
              return commitSha === undefined
                ? Effect.fail(new Error("git cannot resolve this") as never)
                : Effect.succeed({ commitSha } as never);
            },
          }),
        ),
        Layer.provide(dependencies),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-pipelines-test-" })),
        Layer.provide(NodeServices.layer),
      ),
    };
  };

  const withService = <A, E>(
    h: ReturnType<typeof harness>,
    use: (service: OrchestratorMcpService.OrchestratorMcpServiceShape) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      return yield* use(yield* OrchestratorMcpService.OrchestratorMcpService);
    }).pipe(Effect.provide(h.layer));

  it.effect(
    "starts a pipeline by exact name with the caller's mode limits and agent provenance",
    () =>
      Effect.gen(function* () {
        const h = harness({ runtimeMode: "approval-required", interactionMode: "default" });
        const result = yield* withService(h, (service) =>
          service.startPipeline(h.scope, {
            pipeline: "feature delivery",
            prompt: "Add dark mode",
            clientRequestId: "start-1",
          }),
        );
        assert.equal(h.started.length, 1);
        const call = h.started[0] as {
          input: Record<string, unknown>;
          options: Record<string, unknown>;
        };
        assert.equal(call.input.pipelineId, definition.id);
        assert.equal(call.input.projectId, projectId);
        assert.equal(call.input.input, "Add dark mode");
        assert.deepEqual(call.input.workspaceStrategy, { type: "root" });
        assert.equal(call.input.creationSource, "mcp");
        assert.equal(
          call.input.commandId,
          "command:mcp:provider-session%3Amcp-pipeline:start-pipeline:start-1",
        );
        // The runner clamps each step's runtime mode to this limit.
        assert.deepEqual(call.options, {
          createdBy: "agent",
          modeLimit: { runtimeMode: "approval-required", interactionMode: "default" },
        });
        assert.equal(result.runId, "pipeline-run:one");
        assert.equal(result.status, "running");
      }),
  );

  it.effect("starts a pipeline by id", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      yield* withService(h, (service) =>
        service.startPipeline(h.scope, { pipeline: definition.id, prompt: "Go" }),
      );
      const call = h.started[0] as { input: Record<string, unknown> };
      assert.equal(call.input.pipelineId, definition.id);
      assert.isUndefined(call.input.commandId);
    }),
  );

  it.effect("refuses to start a pipeline from a plan-mode thread", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "plan" });
      const error = yield* withService(h, (service) =>
        service
          .startPipeline(h.scope, { pipeline: "Feature delivery", prompt: "Add dark mode" })
          .pipe(Effect.flip),
      );
      assert.equal(error.code, "interaction_mode_escalation_denied");
      assert.include(error.message, "plan mode");
      assert.equal(h.started.length, 0);
    }),
  );

  it.effect("names the available pipelines when the requested one does not exist", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      const error = yield* withService(h, (service) =>
        service.startPipeline(h.scope, { pipeline: "Nightly", prompt: "x" }).pipe(Effect.flip),
      );
      assert.equal(error.code, "invalid_request");
      assert.include(error.message, 'Pipeline "Nightly" was not found');
      assert.include(error.message, "list_pipelines");
      assert.equal(h.started.length, 0);
    }),
  );

  it.effect("lists pipelines with their steps", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      const result = yield* withService(h, (service) => service.listPipelines(h.scope));
      assert.deepEqual(result as unknown, {
        pipelines: [
          {
            pipelineId: definition.id,
            name: "Feature delivery",
            promptOptional: false,
            steps: [
              {
                stepId: "plan",
                name: "Plan",
                providerInstanceId: "codex",
                model: "gpt-5",
                runtimeMode: "approval-required",
                pauseBefore: false,
                compactAfterHandoff: true,
              },
              {
                stepId: "build",
                name: "Build",
                providerInstanceId: "codex",
                model: "gpt-5",
                runtimeMode: "full-access",
                pauseBefore: false,
                compactAfterHandoff: false,
              },
            ],
          },
        ],
      });
    }),
  );

  const externalScope = (h: ReturnType<typeof harness>): McpInvocationScope => ({
    ...h.scope,
    thread: undefined,
    client: { sessionId: "external", label: "Claude Code", access: "approval-required" },
  });
  const upsertedOf = (h: ReturnType<typeof harness>) => {
    const input = h.upserted[0];
    assert.isDefined(input);
    return input!;
  };
  const claude = ProviderInstanceId.make("claudeAgent");

  it.effect("reads one pipeline in full, by name", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      const result = yield* withService(h, (service) =>
        service.getPipeline(h.scope, { pipeline: "feature delivery" }),
      );
      assert.deepEqual(result as unknown, {
        pipelineId: definition.id,
        name: "Feature delivery",
        updatedAt: at,
        promptOptional: false,
        defaultPrompt: "",
        steps: definition.steps.map((entry, index) => ({
          stepId: entry.id,
          name: entry.name,
          providerInstanceId: "codex",
          model: "gpt-5",
          options: {},
          runtimeMode: entry.runtimeMode,
          skills: [],
          promptTemplate: "{{input}}",
          pauseBefore: false,
          compactAfterHandoff: index === 0,
        })),
      });
      const error = yield* withService(h, (service) =>
        service.getPipeline(h.scope, { pipeline: "Nightly" }).pipe(Effect.flip),
      );
      assert.include(error.message, 'Pipeline "Nightly" was not found');
    }),
  );

  it.effect(
    "creates a pipeline with defaults, generated step ids and an idempotent command id",
    () =>
      Effect.gen(function* () {
        const h = harness({ runtimeMode: "auto-accept-edits", interactionMode: "default" });
        const saved = yield* withService(h, (service) =>
          service.savePipeline(h.scope, {
            name: " Colleague review ",
            clientRequestId: "save-1",
            steps: [
              { name: "Read the diff", promptTemplate: "{{input}}", skills: ["$review", "/qa"] },
              { name: "Read the diff!", promptTemplate: " {{previous.output}} ", model: "gpt-6" },
              { stepId: "guide", name: "Write a guide", promptTemplate: "{{previous.output}}" },
            ],
          }),
        );
        const input = upsertedOf(h);
        assert.equal(
          input.commandId,
          "command:mcp:provider-session%3Amcp-pipeline:save-pipeline:save-1",
        );
        assert.isUndefined(input.id);
        assert.equal(input.name, "Colleague review");
        assert.deepEqual(
          input.steps.map((entry) => [
            entry.id,
            entry.skills,
            entry.pauseBefore,
            entry.runtimeMode,
          ]) as ReadonlyArray<unknown>,
          [
            ["read-the-diff", ["review", "qa"], false, "auto-accept-edits"],
            ["read-the-diff-2", [], false, "auto-accept-edits"],
            ["guide", [], false, "auto-accept-edits"],
          ],
        );
        assert.deepEqual<unknown>(input.steps[0]!.modelSelection, {
          instanceId: "codex",
          model: "gpt-5",
        });
        assert.equal(input.steps[1]!.promptTemplate, "{{previous.output}}");
        assert.equal(input.steps[1]!.modelSelection.model, "gpt-6");
        assert.equal(input.steps[0]!.compactAfterHandoff, undefined);
        assert.equal(saved.steps[0]!.compactAfterHandoff, true);

        // Reusing the key returns what the first call made instead of overwriting it.
        const made = { ...definition, id: PipelineService.pipelineIdForCommand(input.commandId!) };
        const replay = harness(
          { runtimeMode: "auto-accept-edits", interactionMode: "default" },
          { pipelines: [made] },
        );
        const replayed = yield* withService(replay, (service) =>
          service.savePipeline(replay.scope, {
            name: "Something else",
            clientRequestId: "save-1",
            steps: [{ name: "Other", promptTemplate: "{{input}}" }],
          }),
        );
        assert.equal(replayed.pipelineId, made.id);
        assert.equal(replayed.name, "Feature delivery");
        assert.equal(replay.upserted.length, 0);
      }),
  );

  it.effect("changes only the named step with stepEdits", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      yield* withService(h, (service) =>
        service.savePipeline(h.scope, {
          pipeline: "Feature delivery",
          stepEdits: [
            { step: "build", promptTemplate: "Build {{previous.output}}", pauseBefore: true },
          ],
        }),
      );
      const input = upsertedOf(h);
      assert.equal(input.id, definition.id);
      assert.equal(input.requireExisting, true);
      assert.equal(input.name, "Feature delivery");
      assert.deepEqual(input.steps, [
        definition.steps[0]!,
        { ...definition.steps[1]!, promptTemplate: "Build {{previous.output}}", pauseBefore: true },
      ]);
    }),
  );

  it.effect("cleans the caller's model settings that a new step inherits", () =>
    Effect.gen(function* () {
      const codex = ProviderInstanceId.make("codex");
      const addStep = (callerModelSelection: OrchestrationV2ThreadShell["modelSelection"]) => {
        const h = harness(
          { runtimeMode: "full-access", interactionMode: "default" },
          { callerModelSelection },
        );
        return withService(h, (service) =>
          service.savePipeline(h.scope, {
            name: "New",
            steps: [{ name: "One", promptTemplate: "{{input}}" }],
          }),
        ).pipe(Effect.map(() => upsertedOf(h).steps[0]!.modelSelection));
      };
      // An option the model no longer describes is dropped, as delegate_task drops it.
      const tuned = yield* addStep({
        instanceId: codex,
        model: "gpt-6",
        options: [
          { id: "effort", value: "high" },
          { id: "retired", value: true },
        ],
      });
      assert.deepEqual(tuned.options, [{ id: "effort", value: "high" }]);
      // A model the provider stopped advertising still runs the caller, so it is not refused.
      const legacy = yield* addStep({ instanceId: codex, model: "gpt-legacy" });
      assert.equal(legacy.model, "gpt-legacy");
    }),
  );

  it.effect("keeps a step's options only while its model stays the same", () =>
    Effect.gen(function* () {
      const tuned = {
        ...step("plan", "Plan", "full-access"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6",
          options: [{ id: "effort", value: "high" }],
        },
      };
      const h = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { pipelines: [{ ...definition, steps: [tuned] }] },
      );
      const save = (fields: { readonly promptTemplate?: string; readonly model?: string }) =>
        withService(h, (service) =>
          service.savePipeline(h.scope, {
            pipeline: definition.id,
            stepEdits: [{ step: "plan", ...fields }],
          }),
        );
      const kept = yield* save({ promptTemplate: "Plan {{input}}" });
      assert.deepEqual(kept.steps[0]!.options, { effort: "high" });
      const switched = yield* save({ model: "gpt-5" });
      assert.deepEqual(switched.steps[0]!.options, {});
      assert.isUndefined(h.upserted[1]!.steps[0]!.modelSelection.options);
    }),
  );

  it.effect("replaces the step list, inheriting omitted fields by stepId", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      yield* withService(h, (service) =>
        service.savePipeline(h.scope, {
          pipeline: definition.id,
          steps: [
            { stepId: "build", name: "Implement" },
            {
              name: "Verify",
              promptTemplate: "{{steps.build.output}}",
              runtimeMode: "approval-required",
            },
            { stepId: "plan" },
          ],
        }),
      );
      const steps = upsertedOf(h).steps;
      assert.deepEqual(
        steps.map((entry) => [entry.id, entry.name]),
        [
          ["build", "Implement"],
          ["verify", "Verify"],
          ["plan", "Plan"],
        ],
      );
      assert.deepEqual(steps[0], { ...definition.steps[1]!, name: "Implement" });
      assert.deepEqual(steps[2], definition.steps[0]);
    }),
  );

  it.effect("refuses invalid saves with readable messages and writes nothing", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      const save = (
        input: Parameters<OrchestratorMcpService.OrchestratorMcpServiceShape["savePipeline"]>[1],
      ) => withService(h, (service) => service.savePipeline(h.scope, input).pipe(Effect.flip));
      const step = { name: "One", promptTemplate: "{{input}}" };
      const cases: ReadonlyArray<readonly [Parameters<typeof save>[0], string]> = [
        [{ pipeline: "Feature delivery", steps: [], stepEdits: [] }, "not both"],
        [{ name: "New" }, "needs a `name` and `steps`"],
        [{ name: "New", stepEdits: [{ step: "a" }] }, "`stepEdits` changes an existing pipeline"],
        [
          { pipeline: "Feature delivery", stepEdits: [{ step: "nope" }] },
          'Step "nope" is not in pipeline',
        ],
        [{ name: "New", steps: [] }, "Add at least one step"],
        [{ name: "x".repeat(81), steps: [step] }, "name has at most 80"],
        [
          { name: "New", steps: [{ ...step, name: "y".repeat(81) }] },
          "Step 1: the name has at most",
        ],
        [{ name: "New", steps: [{ name: "One" }] }, "needs a name and a promptTemplate"],
        [{ name: "New", steps: [{ ...step, skills: ["bad skill"] }] }, "invalid character"],
        [
          { name: "New", steps: [{ ...step, skills: Array.from({ length: 9 }, () => "a") }] },
          "at most 8 skills",
        ],
        [
          {
            name: "New",
            steps: [
              { ...step, promptTemplate: "{{steps.two.output}}" },
              { name: "Two", promptTemplate: "x" },
            ],
          },
          "does not run before it",
        ],
        [
          { name: "New", steps: [{ ...step, options: [{ id: "agent", value: "plan" }] }] },
          "plan agent",
        ],
        [
          { name: "New", steps: [{ ...step, providerInstanceId: claude, model: "m" }] },
          "orchestrator_capabilities",
        ],
        [
          { name: "New", steps: [{ ...step, providerInstanceId: claude }] },
          "pass a model with providerInstanceId",
        ],
        [
          {
            name: "New",
            steps: Array.from({ length: 13 }, (_, index) => ({ ...step, name: `S${index}` })),
          },
          "at most 12 steps",
        ],
        [{ name: "New", steps: [{ ...step, promptTemplate: "  " }] }, "write a prompt template"],
        [{ name: "New", steps: [{ ...step, model: "gpt-9" }] }, "has no model gpt-9"],
        [
          {
            name: "New",
            steps: [{ ...step, model: "gpt-6", options: [{ id: "effort", value: "max" }] }],
          },
          "must be one of",
        ],
        [{ name: "New", steps: [{ ...step, stepId: "Bad Id" }] }, "a stepId has at most"],
        [{ pipeline: "Feature delivery", steps: [{ stepId: "plna" }] }, 'no step has id "plna"'],
        [
          {
            pipeline: "Feature delivery",
            steps: [{ stepId: "build", promptTemplate: "{{steps.plan.output}}" }],
          },
          "which is not a step",
        ],
        [
          {
            pipeline: "Feature delivery",
            stepEdits: [{ step: "plan", providerInstanceId: claude }],
          },
          "needs a model",
        ],
        [
          { pipeline: "Feature delivery", stepEdits: [{ step: "plan", name: "Build" }] },
          "used more than once",
        ],
      ];
      for (const [input, message] of cases) {
        const error = yield* save(input);
        assert.equal(error.code, "invalid_request", message);
        assert.include(error.message, message);
      }
      const external = yield* withService(h, (service) =>
        service.savePipeline(externalScope(h), { name: "New", steps: [step] }).pipe(Effect.flip),
      );
      assert.include(external.message, "no thread to inherit them from");
      assert.equal(h.upserted.length, 0);
    }),
  );

  it.effect("does not recheck the provider of a step whose model did not change", () =>
    Effect.gen(function* () {
      const h = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { providers: [{ ...codexProvider, auth: { status: "unauthenticated" } }] },
      );
      // A saved step on a provider that is signed out here stays editable.
      yield* withService(h, (service) =>
        service.savePipeline(h.scope, { pipeline: "Feature delivery", name: "Renamed" }),
      );
      assert.equal(upsertedOf(h).name, "Renamed");
      const changed = yield* withService(h, (service) =>
        service
          .savePipeline(h.scope, {
            pipeline: "Feature delivery",
            stepEdits: [{ step: "plan", model: "gpt-6" }],
          })
          .pipe(Effect.flip),
      );
      assert.include(changed.message, "provider codex isn't available here");
      assert.equal(h.upserted.length, 1);
    }),
  );

  it.effect("refuses steps above the caller's runtime mode, changed or not, and plan mode", () =>
    Effect.gen(function* () {
      const low = harness({ runtimeMode: "approval-required", interactionMode: "default" });
      // The untouched "build" step is full-access, so even a rename of "plan" is refused.
      const escalation = yield* withService(low, (service) =>
        service
          .savePipeline(low.scope, {
            pipeline: "Feature delivery",
            stepEdits: [{ step: "plan", name: "Think" }],
          })
          .pipe(Effect.flip),
      );
      assert.equal(escalation.code, "runtime_mode_escalation_denied");
      assert.include(escalation.message, 'Step "Build" (full-access)');
      // A client without a thread is capped at the access it was approved with.
      const external = yield* withService(low, (service) =>
        service
          .savePipeline(externalScope(low), {
            name: "New",
            steps: [
              {
                name: "One",
                promptTemplate: "{{input}}",
                providerInstanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5",
                runtimeMode: "auto-accept-edits",
              },
            ],
          })
          .pipe(Effect.flip),
      );
      assert.equal(external.code, "runtime_mode_escalation_denied");
      const plan = harness({ runtimeMode: "full-access", interactionMode: "plan" });
      const planSave = yield* withService(plan, (service) =>
        service
          .savePipeline(plan.scope, { pipeline: "Feature delivery", name: "X" })
          .pipe(Effect.flip),
      );
      const planDelete = yield* withService(plan, (service) =>
        service.deletePipeline(plan.scope, { pipeline: "Feature delivery" }).pipe(Effect.flip),
      );
      assert.equal(planSave.code, "interaction_mode_escalation_denied");
      assert.equal(planDelete.code, "interaction_mode_escalation_denied");
      assert.equal(low.upserted.length + plan.upserted.length + plan.deleted.length, 0);
    }),
  );

  it.effect("does not recreate a pipeline deleted meanwhile", () =>
    Effect.gen(function* () {
      const h = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { upsertError: new PipelineError({ message: "Pipeline not found." }) },
      );
      const error = yield* withService(h, (service) =>
        service
          .savePipeline(h.scope, { pipeline: "Feature delivery", name: "Again" })
          .pipe(Effect.flip),
      );
      assert.include(error.message, "Pipeline not found");
    }),
  );

  it.effect("deletes a pipeline by name and errors on an unknown one", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "auto-accept-edits", interactionMode: "default" });
      const result = yield* withService(h, (service) =>
        service.deletePipeline(h.scope, { pipeline: "Feature delivery" }),
      );
      assert.deepEqual(result, { pipelineId: definition.id, deleted: true });
      assert.deepEqual(h.deleted, [{ id: definition.id }]);
      const error = yield* withService(h, (service) =>
        service.deletePipeline(h.scope, { pipeline: "Nightly" }).pipe(Effect.flip),
      );
      assert.include(error.message, "was not found");
      assert.equal(h.deleted.length, 1);
    }),
  );

  it.effect("lists runs waiting for the user, with why, and pages all runs", () =>
    Effect.gen(function* () {
      const runningStep = (index: number, childThreadId: string) => {
        const { steps } = run();
        return steps.map((entry) =>
          entry.index === index
            ? { ...entry, status: "running" as const, childThreadId: ThreadId.make(childThreadId) }
            : entry,
        );
      };
      const runs = [
        run({
          id: PipelineRunId.make("pipeline-run:done"),
          status: "completed",
          pauseReason: null,
        }),
        run({
          id: PipelineRunId.make("pipeline-run:asking"),
          status: "running",
          pauseReason: null,
          steps: runningStep(1, "thread:asking-step"),
        }),
        run({
          id: PipelineRunId.make("pipeline-run:busy"),
          status: "running",
          pauseReason: null,
          steps: runningStep(1, "thread:busy-step"),
        }),
        run({ id: PipelineRunId.make("pipeline-run:handoff"), pauseReason: "awaiting_handoff" }),
        run({
          id: PipelineRunId.make("pipeline-run:background"),
          pauseReason: "awaiting_handoff",
          steps: runningStep(1, "thread:background-step"),
        }),
        run({
          id: PipelineRunId.make("pipeline-run:stuck"),
          pauseReason: "awaiting_handoff",
          steps: runningStep(1, "thread:stuck-step"),
        }),
        run({
          id: PipelineRunId.make("pipeline-run:finished-work"),
          pauseReason: "awaiting_handoff",
          steps: runningStep(1, "thread:finished-step"),
        }),
        run({
          id: PipelineRunId.make("pipeline-run:waking"),
          pauseReason: "awaiting_handoff",
          steps: runningStep(1, "thread:waking-step"),
        }),
      ];
      // A step thread whose turn ended with work still running; the clock below sits 3 hours in.
      const endedWithWork = (id: string, endedAtMs: number, taskId = "command:dev-server") => ({
        ...liveThreadShell(ThreadId.make(id), { activeRunId: null }),
        status: "completed" as const,
        latestRunCompletedAt: DateTime.makeUnsafe(endedAtMs),
        pendingBackgroundTasks: [{ taskId, kind: "command" as const }],
      });
      const hours = (count: number) => count * 3_600_000;
      yield* TestClock.adjust(Duration.hours(3));
      const asking = {
        ...liveThreadShell(ThreadId.make("thread:asking-step")),
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request:approve"),
          kind: "command" as const,
          createdAt: DateTime.makeUnsafe(at),
        },
      };
      const h = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        {
          runs,
          shells: [
            asking,
            liveThreadShell(ThreadId.make("thread:busy-step")),
            endedWithWork("thread:background-step", hours(2.5)),
            endedWithWork("thread:stuck-step", 0),
            {
              ...endedWithWork("thread:finished-step", 0),
              pendingBackgroundTasks: [],
            },
            // Work that ended woke the agent; the run stays paused until that turn hands off.
            liveThreadShell(ThreadId.make("thread:waking-step")),
          ],
        },
      );

      const waiting = yield* withService(h, (service) =>
        service.listPipelineRuns(h.scope, { needsAttention: true, limit: 1 }),
      );
      assert.equal(waiting.total, 4);
      assert.equal(waiting.nextCursor, 1);
      assert.deepEqual<unknown>(
        waiting.runs.map((entry) => [entry.runId, entry.attention]),
        [["pipeline-run:asking", "pending_request"]],
      );
      const rest = yield* withService(h, (service) =>
        service.listPipelineRuns(h.scope, { needsAttention: true, cursor: 1 }),
      );
      assert.deepEqual<unknown>(
        rest.runs.map((entry) => [entry.runId, entry.attention]),
        [
          ["pipeline-run:handoff", "awaiting_handoff"],
          ["pipeline-run:stuck", "possibly_stuck"],
          ["pipeline-run:finished-work", "awaiting_handoff"],
        ],
      );
      assert.equal(rest.nextCursor, null);

      const all = yield* withService(h, (service) => service.listPipelineRuns(h.scope, {}));
      assert.equal(all.total, 8);
      assert.deepEqual(
        all.runs.map((entry) => entry.attention),
        [
          null,
          "pending_request",
          null,
          "awaiting_handoff",
          null,
          "possibly_stuck",
          "awaiting_handoff",
          null,
        ],
      );
      assert.isString(all.runs[1]?.steps[1]?.link);
      assert.notProperty(all.runs[0]?.steps[0], "outputPreview");
    }),
  );

  it.effect("reports a run's status with each step's thread link and output preview", () =>
    Effect.gen(function* () {
      const h = harness({ runtimeMode: "full-access", interactionMode: "default" });
      const status = yield* withService(h, (service) =>
        service.pipelineStatus(h.scope, { runId: PipelineRunId.make("pipeline-run:one") }),
      );
      assert.equal(status.name, "Feature delivery");
      assert.equal(status.status, "paused");
      assert.equal(status.pauseReason, "awaiting_continue");
      assert.equal(status.currentStepIndex, 1);
      assert.equal(status.threadId, "thread:pipeline-parent");
      assert.isString(status.link);
      assert.deepEqual<unknown>(
        status.steps.map((entry) => ({
          index: entry.index,
          name: entry.name,
          status: entry.status,
          threadId: entry.threadId,
          hasLink: entry.link !== undefined,
          outputPreview: entry.outputPreview,
        })),
        [
          {
            index: 0,
            name: "Plan",
            status: "completed",
            threadId: "thread:pipeline-step-0",
            hasLink: true,
            outputPreview: "Plan: add a theme toggle.",
          },
          {
            index: 1,
            name: "Build",
            status: "pending",
            threadId: null,
            hasLink: false,
            outputPreview: null,
          },
        ],
      );
    }),
  );

  it.effect("continues a run only when the remaining steps fit the caller's modes", () =>
    Effect.gen(function* () {
      // Step 1 runs at full-access, which an approval-required caller could not have started.
      const narrow = harness({ runtimeMode: "approval-required", interactionMode: "default" });
      const denied = yield* withService(narrow, (service) =>
        service
          .continuePipeline(narrow.scope, {
            runId: PipelineRunId.make("pipeline-run:one"),
            stepIndex: 1,
          })
          .pipe(Effect.flip),
      );
      assert.equal(denied.code, "runtime_mode_escalation_denied");
      assert.equal(narrow.continued.length, 0);

      const plan = harness({ runtimeMode: "full-access", interactionMode: "plan" });
      const planDenied = yield* withService(plan, (service) =>
        service
          .continuePipeline(plan.scope, {
            runId: PipelineRunId.make("pipeline-run:one"),
            stepIndex: 1,
          })
          .pipe(Effect.flip),
      );
      assert.equal(planDenied.code, "interaction_mode_escalation_denied");
      assert.equal(plan.continued.length, 0);

      const wide = harness({ runtimeMode: "full-access", interactionMode: "default" });
      const resumed = yield* withService(wide, (service) =>
        service.continuePipeline(wide.scope, {
          runId: PipelineRunId.make("pipeline-run:one"),
          stepIndex: 1,
        }),
      );
      assert.equal(resumed.status, "running");
      assert.deepEqual(wide.continued, [
        { runId: PipelineRunId.make("pipeline-run:one"), stepIndex: 1 },
      ]);
    }),
  );

  it.effect("refuses to continue a user's awaiting_continue pause but not a failed step", () =>
    Effect.gen(function* () {
      const gated = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { run: { createdBy: "user" } },
      );
      const refused = yield* withService(gated, (service) =>
        service
          .continuePipeline(gated.scope, {
            runId: PipelineRunId.make("pipeline-run:one"),
            stepIndex: 1,
          })
          .pipe(Effect.flip),
      );
      assert.equal(refused.code, "invalid_request");
      assert.include(refused.message, "only they can continue it");
      assert.equal(gated.continued.length, 0);

      const failed = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { run: { createdBy: "user", pauseReason: "step_failed" } },
      );
      yield* withService(failed, (service) =>
        service.continuePipeline(failed.scope, {
          runId: PipelineRunId.make("pipeline-run:one"),
          stepIndex: 1,
        }),
      );
      assert.equal(failed.continued.length, 1);
    }),
  );

  it.effect("refuses to continue or redo a run the user paused mid-step", () =>
    Effect.gen(function* () {
      const paused = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { run: { createdBy: "user", pauseReason: "step_stopped", pausedByUser: true } },
      );
      const refused = yield* withService(paused, (service) =>
        service
          .continuePipeline(paused.scope, {
            runId: PipelineRunId.make("pipeline-run:one"),
            stepIndex: 1,
          })
          .pipe(Effect.flip),
      );
      assert.include(refused.message, "only they can continue it");
      assert.equal(paused.continued.length, 0);
      // Feedback would relaunch the paused step, which is the same as continuing it.
      const redo = yield* withService(paused, (service) =>
        service
          .revisePipelineStep(paused.scope, {
            runId: PipelineRunId.make("pipeline-run:one"),
            stepIndex: 1,
            feedback: "Try again",
          })
          .pipe(Effect.flip),
      );
      assert.include(redo.message, "only they can resume it");
      assert.equal(paused.revised.length, 0);
    }),
  );

  it.effect("lets the run's coordinator chat continue a user's awaiting_continue pause", () =>
    Effect.gen(function* () {
      const coordinator = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        {
          run: { createdBy: "user", parentThreadId: callerThreadId },
          pipelineThread: { runId: PipelineRunId.make("pipeline-run:one"), stepId: null },
        },
      );
      yield* withService(coordinator, (service) =>
        service.continuePipeline(coordinator.scope, {
          runId: PipelineRunId.make("pipeline-run:one"),
          stepIndex: 1,
        }),
      );
      assert.equal(coordinator.continued.length, 1);
    }),
  );

  it.effect("sends feedback as the coordinator, as another agent, and never from a step", () =>
    Effect.gen(function* () {
      const runId = PipelineRunId.make("pipeline-run:one");
      const input = { runId, stepIndex: 0, feedback: "Plan misses dark mode" };
      const modes = { runtimeMode: "full-access", interactionMode: "default" } as const;
      const coordinator = harness(modes, {
        run: { parentThreadId: callerThreadId },
        pipelineThread: { runId, stepId: null },
      });
      yield* withService(coordinator, (service) =>
        service.revisePipelineStep(coordinator.scope, input),
      );
      assert.deepEqual(coordinator.revised, [{ ...input, author: "coordinator" }]);

      const other = harness(modes);
      yield* withService(other, (service) => service.revisePipelineStep(other.scope, input));
      assert.deepEqual(other.revised, [{ ...input, author: "agent" }]);

      const step = harness(modes, { pipelineThread: { runId, stepId: "plan" } });
      const refused = yield* withService(step, (service) =>
        service.revisePipelineStep(step.scope, input).pipe(Effect.flip),
      );
      assert.equal(refused.code, "invalid_request");
      assert.equal(step.revised.length, 0);

      // A task a step delegated is part of that step too.
      const stepThreadId = ThreadId.make("thread:pipeline-step-0");
      const delegated = harness(modes, {
        callerParentThreadId: stepThreadId,
        shells: [{ ...liveThreadShell(stepThreadId), pipeline: { runId, stepId: "plan" } }],
      });
      const delegatedRefused = yield* withService(delegated, (service) =>
        service.revisePipelineStep(delegated.scope, input).pipe(Effect.flip),
      );
      assert.equal(delegatedRefused.code, "invalid_request");
      assert.equal(delegated.revised.length, 0);
    }),
  );

  it.effect(
    "the coordinator runs its run's steps at their modes; another agent only within its own",
    () =>
      Effect.gen(function* () {
        const runId = PipelineRunId.make("pipeline-run:one");
        const narrow = { runtimeMode: "approval-required", interactionMode: "default" } as const;
        // The coordinator has the first step's approval-required mode; step 2 runs at full-access.
        const coordinator = harness(narrow, {
          run: { createdBy: "user", parentThreadId: callerThreadId },
          pipelineThread: { runId, stepId: null },
        });
        yield* withService(coordinator, (service) =>
          Effect.all([
            service.continuePipeline(coordinator.scope, { runId, stepIndex: 1 }),
            service.revisePipelineStep(coordinator.scope, { runId, stepIndex: 0, feedback: "x" }),
          ]),
        );
        assert.equal(coordinator.continued.length, 1);
        assert.deepEqual(coordinator.revised, [
          { runId, stepIndex: 0, feedback: "x", author: "coordinator" },
        ]);

        const planning = harness(
          { runtimeMode: "full-access", interactionMode: "plan" },
          { run: { parentThreadId: callerThreadId }, pipelineThread: { runId, stepId: null } },
        );
        const planRefused = yield* withService(planning, (service) =>
          service
            .revisePipelineStep(planning.scope, { runId, stepIndex: 0, feedback: "x" })
            .pipe(Effect.flip),
        );
        assert.equal(planRefused.code, "interaction_mode_escalation_denied");

        const other = harness(narrow);
        const otherRefused = yield* withService(other, (service) =>
          service
            .revisePipelineStep(other.scope, { runId, stepIndex: 0, feedback: "x" })
            .pipe(Effect.flip),
        );
        assert.equal(otherRefused.code, "runtime_mode_escalation_denied");
        assert.equal(other.revised.length, 0);

        // Every step fits, but the user raised step 1's thread to full-access since it ran.
        const stepThreadId = ThreadId.make("thread:pipeline-step-0");
        const raised = harness(narrow, {
          run: {
            definition: {
              name: definition.name,
              defaultPrompt: "",
              steps: definition.steps.map((entry) => ({
                ...entry,
                runtimeMode: "approval-required",
              })),
            },
          },
          shells: [liveThreadShell(stepThreadId, { runtimeMode: "full-access" })],
        });
        const raisedRefused = yield* withService(raised, (service) =>
          service
            .revisePipelineStep(raised.scope, { runId, stepIndex: 0, feedback: "x" })
            .pipe(Effect.flip),
        );
        assert.equal(raisedRefused.code, "runtime_mode_escalation_denied");
        assert.equal(raised.revised.length, 0);
      }),
  );

  it.effect("starts a pipeline in the caller's worktree, or its own worktree on request", () =>
    Effect.gen(function* () {
      const modes = { runtimeMode: "full-access", interactionMode: "default" } as const;
      const checkout = { worktreePath: "/home/user/acme-wt", branch: "feat/dark" };
      const shared = harness(modes, { checkout });
      yield* withService(shared, (service) =>
        service.startPipeline(shared.scope, { pipeline: definition.id, prompt: "Go" }),
      );
      assert.deepEqual(
        (shared.started[0] as { input: { workspaceStrategy: unknown } }).input.workspaceStrategy,
        { type: "existing_worktree", worktreePath: "/home/user/acme-wt", branch: "feat/dark" },
      );

      const isolated = harness(modes, {
        checkout,
        resolveCommit: () => "abc123",
      });
      yield* withService(isolated, (service) =>
        service.startPipeline(isolated.scope, {
          pipeline: definition.id,
          prompt: "Go",
          worktree: true,
        }),
      );
      assert.deepEqual(
        (isolated.started[0] as { input: { workspaceStrategy: unknown } }).input.workspaceStrategy,
        // The checkout's branch still points at its commit, so the base names the branch.
        { type: "worktree", baseRef: "feat/dark", startFromOrigin: false },
      );

      // A checkout whose commit the project root lacks cannot seed the worktree.
      const foreign = harness(modes, {
        checkout,
        resolveCommit: (cwd) => (cwd === "/home/user/acme-wt" ? "abc123" : undefined),
      });
      const error = yield* withService(foreign, (service) =>
        service
          .startPipeline(foreign.scope, { pipeline: definition.id, prompt: "Go", worktree: true })
          .pipe(Effect.flip),
      );
      assert.equal(error.code, "invalid_request");
      assert.include(error.message, 'project "Acme" (/home/user/acme)');
      assert.include(error.message, "Omit worktree");
      assert.equal(foreign.started.length, 0);
    }),
  );

  it.effect("maps fixable pipeline errors to invalid_request and hides internal causes", () =>
    Effect.gen(function* () {
      const modes = { runtimeMode: "full-access", interactionMode: "default" } as const;
      const runId = PipelineRunId.make("pipeline-run:one");
      const stale = harness(modes, {
        getRunError: new PipelineError({ message: "Pipeline run not found.", runId }),
      });
      const notFound = yield* withService(stale, (service) =>
        service.pipelineStatus(stale.scope, { runId }).pipe(Effect.flip),
      );
      assert.equal(notFound.code, "invalid_request");
      assert.equal(notFound.message, "Pipeline run not found.");

      const broken = harness(modes, {
        getRunError: new PipelineError({
          message: "Could not read pipeline run.",
          runId,
          cause: new Error("SQLITE_BUSY at /home/user/.t3/statev2.sqlite"),
        }),
      });
      const internal = yield* withService(broken, (service) =>
        service.pipelineStatus(broken.scope, { runId }).pipe(Effect.flip),
      );
      assert.equal(internal.code, "orchestration_error");
      assert.notInclude(internal.message, "SQLITE");
    }),
  );

  it.effect("hands off a pipeline step's output from its own thread", () =>
    Effect.gen(function* () {
      const h = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        {
          pipelineThread: { runId: PipelineRunId.make("pipeline-run:one"), stepId: "plan" },
        },
      );
      const result = yield* withService(h, (service) =>
        service.handoffPipelineStep(h.scope, { output: "The plan" }),
      );
      assert.deepEqual(h.handedOff, [
        { runId: "pipeline-run:one", threadId: callerThreadId, output: "The plan" },
      ]);
      assert.equal(result.runId, "pipeline-run:one");
      assert.include(result.next, "End your turn now");
    }),
  );

  it.effect("refuses a handoff from a thread that is not a pipeline step", () =>
    Effect.gen(function* () {
      for (const pipelineThread of [
        undefined,
        { runId: PipelineRunId.make("pipeline-run:one"), stepId: null },
      ]) {
        const h = harness(
          { runtimeMode: "full-access", interactionMode: "default" },
          pipelineThread === undefined ? {} : { pipelineThread },
        );
        const refused = yield* Effect.flip(
          withService(h, (service) => service.handoffPipelineStep(h.scope, { output: "x" })),
        );
        assert.include(refused.message, "not a pipeline step");
        assert.deepEqual(h.handedOff, []);
      }
    }),
  );

  it.effect("passes a step's out-of-scope request to the run's coordinator", () =>
    Effect.gen(function* () {
      const h = harness(
        { runtimeMode: "full-access", interactionMode: "default" },
        { pipelineThread: { runId: PipelineRunId.make("pipeline-run:one"), stepId: "plan" } },
      );
      const result = yield* withService(h, (service) =>
        service.escalateToPipelineCoordinator(h.scope, {
          request: "Fix the button",
          reason: "Review does not change code",
        }),
      );
      assert.deepEqual(h.escalated, [
        {
          runId: "pipeline-run:one",
          threadId: callerThreadId,
          stepLink: formatThreadLink({
            environmentId: h.scope.environmentId,
            threadId: callerThreadId,
          }),
          request: "Fix the button",
          reason: "Review does not change code",
        },
      ]);
      assert.include(result.link, "coordinator-thread");

      // A step cannot start a coordinator turn that runs broader than the step itself.
      const narrow = harness(
        { runtimeMode: "approval-required", interactionMode: "default" },
        {
          pipelineThread: { runId: PipelineRunId.make("pipeline-run:one"), stepId: "plan" },
          shells: [
            liveThreadShell(ThreadId.make("thread:pipeline-parent"), {
              runtimeMode: "full-access",
            }),
          ],
        },
      );
      const refused = yield* withService(narrow, (service) =>
        service
          .escalateToPipelineCoordinator(narrow.scope, { request: "x", reason: "y" })
          .pipe(Effect.flip),
      );
      assert.equal(refused.code, "runtime_mode_escalation_denied");
      assert.include(refused.message, "broader permissions");
      assert.deepEqual(narrow.escalated, []);
    }),
  );

  it.effect("refuses an escalation from a thread that is not a pipeline step", () =>
    Effect.gen(function* () {
      for (const pipelineThread of [
        undefined,
        { runId: PipelineRunId.make("pipeline-run:one"), stepId: null },
      ]) {
        const h = harness(
          { runtimeMode: "full-access", interactionMode: "default" },
          pipelineThread === undefined ? {} : { pipelineThread },
        );
        const refused = yield* Effect.flip(
          withService(h, (service) =>
            service.escalateToPipelineCoordinator(h.scope, { request: "x", reason: "y" }),
          ),
        );
        assert.include(refused.message, "not a pipeline step");
        assert.deepEqual(h.escalated, []);
      }
    }),
  );
});
