import {
  aggregatePipelineStepStatus,
  isShellPossiblyStuck,
  livePipelineRunOf,
  pipelineAttentionTargets,
  pipelineEarlierFoldKey,
  pipelineParentsOfSteps,
  pipelineProgressSegments,
  pipelineShownSteps,
  pipelineStepAttempts,
  pipelineStepLabel,
  threadBackgroundWait,
  type PipelineLiveRuns,
  type PipelineProgressStatus,
  type PipelineStepWaitOf,
  type PossiblyStuckClock,
} from "./pipelineNesting.ts";
import { formatCompactRelativeTime } from "../relativeTime.ts";
import { partitionPipelineThreadList } from "./pipelineThreadList.ts";
import type { EnvironmentThreadShell } from "./shell.ts";
import { adjacentGroupMembers, threadGroupIcons } from "./threadGroups.ts";
import {
  buildProjectFolderSections,
  createMemoizedSectionThreadSorters,
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  filterVisibleThreadListThreads,
  getThreadListOrderedSection,
  layoutThreadGroupSection,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  resolveThreadListWokeAt,
  searchThreadList,
  spliceProjectFolderListItems,
  threadHasUnseenCompletion,
  threadListRowsAreEqual,
  withThreadGroupHeadings,
  type ThreadListPendingTask,
  type ThreadListSection,
  type ThreadListGroupHeading,
  type ThreadListGroupHeadingPlacement,
  type ThreadListGroupListItem,
  type ThreadListItem,
  type ThreadListLayout,
  type ThreadListMessageMatches,
  type ThreadListRowItem,
  type ThreadListProjectFolders,
  type ThreadListStatus,
  type ThreadListThreadRow,
} from "./threadList.ts";
import {
  applyPendingThreadOrder,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
  type ThreadMoveAvailability,
} from "./threadOrder.ts";
import { filterSearchableThreads, threadSearchMatchKey } from "./threadSearch.ts";
import { snoozeWakeLabel } from "./threadSettled.ts";
import { resolveSettledThreadTimestamp, resolveThreadActivityTimestamp } from "./threadSort.ts";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PipelineRunSummary } from "@t3tools/contracts/pipeline";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { mSource, type M } from "gt-i18n";

/** The shared list status, or stuck when background work outlived the user's threshold. */
export type ThreadRowStatus = ThreadListStatus | "stuck";

export interface PipelineSegment {
  readonly stepId: string;
  readonly status: PipelineProgressStatus;
}

export interface PipelineThreadListItem extends ThreadListItem {
  /** A pipeline step, listed under its parent. */
  readonly nested?: boolean;
  /** Whether this is the last step of its pipeline. */
  readonly isLastStep?: boolean;
  /** Background work outlived the user's threshold since the last turn ended. */
  readonly possiblyStuck?: boolean;
  /** On a pipeline's parent: what its steps and live run need. On a step: what it needs. */
  readonly stepStatus?: ReturnType<typeof aggregatePipelineStepStatus>;
  /** On a pipeline step: its label under the parent. */
  readonly stepLabel?: string;
  /** On a step of a live run that will redo it: its finished state is not news. */
  readonly suppressUnseenDone?: boolean;
  /** On an earlier attempt of a step: its number, shown dimmed. */
  readonly earlierAttempt?: number;
  /** The fold row of a pipeline's earlier attempts. `thread` is the parent. */
  readonly earlierFold?: {
    readonly foldKey: string;
    readonly count: number;
    readonly expanded: boolean;
  };
  /** On a pipeline's parent: the step its attention badge opens; null opens the parent. */
  readonly attentionTarget?: EnvironmentThreadShell | null;
  /** On a pipeline's parent: the name of `attentionTarget`. */
  readonly attentionLabel?: string;
  /** On a pipeline's parent: one progress bar segment per step, in run order. */
  readonly pipelineProgress?: ReadonlyArray<PipelineSegment>;
  /** On a pipeline's parent with step rows: whether they all show. */
  readonly pipelineExpanded?: boolean;
}

export interface PipelineThreadListLayout extends Omit<ThreadListLayout, "items"> {
  readonly items: PipelineThreadListItem[];
  readonly stuckCount: number;
  readonly stuckShelfHeaderIndex: number | null;
  readonly pausedCount: number;
  readonly pausedShelfHeaderIndex: number | null;
}

export interface PipelineThreadRowListItem extends Omit<ThreadListThreadRow, "item"> {
  readonly item: PipelineThreadListItem;
}

export interface StuckShelfListItem {
  readonly type: "list-stuck-shelf";
  readonly key: "list-stuck-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface PausedShelfListItem {
  readonly type: "list-paused-shelf";
  readonly key: "list-paused-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export type PipelineThreadListListItem<P extends ThreadListPendingTask = ThreadListPendingTask> =
  | Exclude<ThreadListRowItem<P>, ThreadListThreadRow>
  | PipelineThreadRowListItem
  | StuckShelfListItem
  | PausedShelfListItem;

const threadKey = (thread: { readonly environmentId: EnvironmentId; readonly id: string }) =>
  `${thread.environmentId}:${thread.id}`;

/**
 * The threads past the user's threshold. The list keys its layout on this set, not on the
 * clock, so a minute tick rebuilds nothing until a thread actually crosses the line.
 */
export function possiblyStuckThreadKeys(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  stuckClockOf: (environmentId: EnvironmentId) => PossiblyStuckClock | undefined,
): ReadonlyArray<string> {
  return threads
    .filter((thread) => isShellPossiblyStuck(thread, stuckClockOf(thread.environmentId)))
    .map(threadKey)
    .sort();
}

export function resolvePipelineRowStatus(
  thread: Parameters<typeof resolveThreadListRowStatus>[0],
  possiblyStuck = false,
): ThreadRowStatus {
  const status = resolveThreadListRowStatus(thread);
  if (possiblyStuck && (status === "ready" || status === "waiting")) return "stuck";
  return status;
}

/** `getThreadListOrderedSection` where a pipeline's steps move with their parent, holding no place of their own. */
export function getPipelineOrderedSection(
  input: Parameters<typeof getThreadListOrderedSection>[0],
): EnvironmentThreadShell[] {
  const parentOfStep = pipelineParentsOfSteps(
    filterVisibleThreadListThreads(input.threads, {
      delegatedUnderParent: input.delegatedUnderParent,
    }),
  );
  return getThreadListOrderedSection(
    parentOfStep.size === 0
      ? input
      : {
          ...input,
          threads: input.threads.filter((thread) => !parentOfStep.has(threadKey(thread))),
        },
  );
}

function samePipelineProgress(
  left: ReadonlyArray<PipelineSegment> | undefined,
  right: ReadonlyArray<PipelineSegment> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  return left.every(
    (segment, index) =>
      segment.stepId === right[index]!.stepId && segment.status === right[index]!.status,
  );
}

/** `threadListRowsAreEqual` for thread rows, including what pipelines and Possibly stuck add. */
export function pipelineThreadRowsAreEqual(
  previous: PipelineThreadRowListItem,
  next: PipelineThreadRowListItem,
): boolean {
  const left = previous.item;
  const right = next.item;
  return (
    threadListRowsAreEqual(previous, next) &&
    left.possiblyStuck === right.possiblyStuck &&
    left.nested === right.nested &&
    left.isLastStep === right.isLastStep &&
    left.stepStatus === right.stepStatus &&
    left.stepLabel === right.stepLabel &&
    left.suppressUnseenDone === right.suppressUnseenDone &&
    left.earlierAttempt === right.earlierAttempt &&
    left.earlierFold?.foldKey === right.earlierFold?.foldKey &&
    left.earlierFold?.count === right.earlierFold?.count &&
    left.earlierFold?.expanded === right.earlierFold?.expanded &&
    left.attentionTarget === right.attentionTarget &&
    left.attentionLabel === right.attentionLabel &&
    left.pipelineExpanded === right.pipelineExpanded &&
    samePipelineProgress(left.pipelineProgress, right.pipelineProgress)
  );
}

/** `threadListRowsAreEqual` for every row of the pipeline list. */
export function pipelineThreadListRowsAreEqual<P extends ThreadListPendingTask>(
  previous: PipelineThreadListListItem<P>,
  next: PipelineThreadListListItem<P>,
): boolean {
  if (next.type === "list-thread") {
    return previous.type === "list-thread" && pipelineThreadRowsAreEqual(previous, next);
  }
  if (next.type === "list-stuck-shelf" || next.type === "list-paused-shelf") {
    return (
      previous.type === next.type &&
      previous.count === next.count &&
      previous.expanded === next.expanded &&
      previous.disabled === next.disabled
    );
  }
  return (
    previous.type !== "list-stuck-shelf" &&
    previous.type !== "list-paused-shelf" &&
    threadListRowsAreEqual<P>(previous, next)
  );
}

function resolveTimeLabel(
  item: PipelineThreadListItem,
  showSnoozeWakeLabel: boolean,
  resolve: M,
): string {
  const { thread, variant, snoozed } = item;
  if (showSnoozeWakeLabel) return "";
  if (
    variant !== "slim" &&
    (resolveThreadListRowStatus(thread) !== "ready" ||
      item.wokeAt !== null ||
      threadHasUnseenCompletion(thread))
  )
    return "";
  const settledTimestamp =
    variant === "slim" && !snoozed ? resolveSettledThreadTimestamp(thread) : null;
  return formatCompactRelativeTime(
    settledTimestamp ?? resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
    resolve,
  );
}

export function buildPipelineThreadListListItems<P extends ThreadListPendingTask>(input: {
  readonly items: ReadonlyArray<PipelineThreadListItem>;
  readonly pendingTasks: ReadonlyArray<P>;
  readonly projectFolders?: ThreadListLayout["projectFolders"];
  readonly workingCount?: number;
  readonly workingShelfExpanded?: boolean;
  readonly workingShelfHeaderIndex?: number | null;
  readonly stuckCount?: number;
  readonly stuckShelfExpanded?: boolean;
  readonly stuckShelfHeaderIndex?: number | null;
  readonly pausedCount?: number;
  readonly pausedShelfExpanded?: boolean;
  readonly pausedShelfHeaderIndex?: number | null;
  readonly snoozedCount?: number;
  readonly snoozedShelfExpanded?: boolean;
  readonly snoozedShelfHeaderIndex?: number | null;
  readonly settledCount?: number;
  readonly settledShelfExpanded?: boolean;
  readonly settledShelfHeaderIndex?: number | null;
  readonly snoozeLabelNow?: string;
  /** Rows report `reorderSupported` only when the app passes these. */
  readonly pinReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled?: boolean;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly moveAvailability?: ReadonlyMap<string, ThreadMoveAvailability>;
  readonly shelfPreferencesLoading?: boolean;
  readonly groupHeadings?: ThreadListLayout["groupHeadings"];
  readonly resolve?: M;
}): PipelineThreadListListItem<P>[] {
  const resolve = input.resolve ?? mSource;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const headings = input.groupHeadings ?? [];
  // A Snoozed heading that shows one wake time for its rows replaces their own labels.
  const sharedWakeGroups = new Set(
    headings.flatMap(({ heading }) => (heading.sharedWakeAt !== null ? [heading.group.id] : [])),
  );
  const threadItems = input.items.map((item): PipelineThreadListListItem<P> => {
    const snoozeWakeLabelText =
      item.snoozed &&
      item.thread.snoozedUntil != null &&
      input.snoozeLabelNow !== undefined &&
      !(item.thread.group && sharedWakeGroups.has(item.thread.group.id))
        ? snoozeWakeLabel(item.thread.snoozedUntil, { now: input.snoozeLabelNow }, resolve)
        : undefined;
    const move =
      item.variant === "card" ? input.moveAvailability?.get(threadKey(item.thread)) : undefined;
    const reorderSupported =
      !item.snoozed &&
      item.nested !== true &&
      item.earlierFold === undefined &&
      (item.pinned
        ? input.pinReorderEnvironmentIds?.has(item.thread.environmentId) === true
        : input.workingShelfEnabled !== true &&
          input.activeReorderEnvironmentIds?.has(item.thread.environmentId) === true);
    return {
      type: "list-thread",
      key: `list-thread:${threadKey(item.thread)}${item.earlierFold ? "#earlier" : ""}`,
      item,
      snoozeWakeLabelText,
      timeLabel: resolveTimeLabel(item, snoozeWakeLabelText !== undefined, resolve),
      showTrailingDivider: false,
      hasQueuedMessages: queuedThreadKeys?.has(threadKey(item.thread)) === true,
      reorderSupported,
      canMoveUp: move?.canMoveUp === true,
      canMoveDown: move?.canMoveDown === true,
    };
  });
  const pendingItems = input.pendingTasks.map(
    (pendingTask, index): PipelineThreadListListItem<P> => ({
      type: "list-pending",
      key: `list-${pendingTask.key}`,
      pendingTask,
      showPendingDivider: index === 0,
      showTrailingDivider: false,
    }),
  );
  const workingCount = input.workingCount ?? 0;
  const workingShelfHeaderIndex = input.workingShelfHeaderIndex ?? null;
  const stuckCount = input.stuckCount ?? 0;
  const stuckShelfHeaderIndex = input.stuckShelfHeaderIndex ?? null;
  const pausedCount = input.pausedCount ?? 0;
  const pausedShelfHeaderIndex = input.pausedShelfHeaderIndex ?? null;
  const snoozedCount = input.snoozedCount ?? 0;
  const snoozedShelfHeaderIndex = input.snoozedShelfHeaderIndex ?? null;
  const settledCount = input.settledCount ?? 0;
  const settledShelfHeaderIndex = input.settledShelfHeaderIndex ?? null;
  const snoozedEnd = settledShelfHeaderIndex ?? threadItems.length;
  const pausedEnd = snoozedShelfHeaderIndex ?? snoozedEnd;
  const stuckEnd = pausedShelfHeaderIndex ?? pausedEnd;
  const workingEnd = stuckShelfHeaderIndex ?? stuckEnd;
  const activeEnd = workingShelfHeaderIndex ?? workingEnd;
  const shelfDisabled = input.shelfPreferencesLoading === true;
  const toGroupItem = (heading: ThreadListGroupHeading): ThreadListGroupListItem => ({
    type: "list-group",
    key: `list-${heading.key}`,
    heading,
    sharedWakeLabelText:
      heading.sharedWakeAt !== null && input.snoozeLabelNow !== undefined
        ? snoozeWakeLabel(heading.sharedWakeAt, { now: input.snoozeLabelNow }, resolve)
        : undefined,
  });
  const section = (start: number, end: number, sections: ReadonlyArray<ThreadListSection>) =>
    withThreadGroupHeadings(threadItems, start, end, headings, sections, toGroupItem);
  const folders = input.projectFolders;
  // Folders list only the active section, whose rows have no headings.
  const pinnedEnd = folders?.[0]?.startIndex ?? activeEnd;
  const result: PipelineThreadListListItem<P>[] = [
    ...pendingItems,
    ...(folders != null
      ? [
          ...section(0, pinnedEnd, ["pinned"]),
          ...spliceProjectFolderListItems(threadItems, activeEnd, folders, shelfDisabled).slice(
            pinnedEnd,
          ),
        ]
      : section(0, activeEnd, ["pinned", "active"])),
  ];
  if (workingShelfHeaderIndex !== null && workingCount > 0) {
    result.push({
      type: "list-working-shelf",
      key: "list-working-shelf",
      count: workingCount,
      expanded: input.workingShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(workingShelfHeaderIndex, workingEnd, ["working"]));
  }
  if (stuckShelfHeaderIndex !== null && stuckCount > 0) {
    result.push({
      type: "list-stuck-shelf",
      key: "list-stuck-shelf",
      count: stuckCount,
      expanded: input.stuckShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...threadItems.slice(stuckShelfHeaderIndex, stuckEnd));
  }
  if (pausedShelfHeaderIndex !== null && pausedCount > 0) {
    result.push({
      type: "list-paused-shelf",
      key: "list-paused-shelf",
      count: pausedCount,
      expanded: input.pausedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...threadItems.slice(pausedShelfHeaderIndex, pausedEnd));
  }
  if (snoozedShelfHeaderIndex !== null && snoozedCount > 0) {
    result.push({
      type: "list-snoozed-shelf",
      key: "list-snoozed-shelf",
      count: snoozedCount,
      expanded: input.snoozedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(snoozedShelfHeaderIndex, snoozedEnd, ["snoozed"]));
  }
  if (settledShelfHeaderIndex !== null && settledCount > 0) {
    result.push({
      type: "list-settled-shelf",
      key: "list-settled-shelf",
      count: settledCount,
      expanded: input.settledShelfExpanded !== false,
      disabled: shelfDisabled,
    });
    result.push(...section(settledShelfHeaderIndex, threadItems.length, ["settled"]));
  }
  return result.map((entry, index) => {
    if (entry.type !== "list-thread" && entry.type !== "list-pending") return entry;
    const next = result[index + 1];
    const showTrailingDivider =
      next?.type === "list-thread" || (next?.type === "list-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
}

let sortSettledThreadsReusingLast:
  | ReturnType<typeof createMemoizedSettledThreadSorter<EnvironmentThreadShell>>
  | undefined;
let sortSectionsReusingLast:
  | ReturnType<typeof createMemoizedSectionThreadSorters<EnvironmentThreadShell>>
  | undefined;

const NO_CONTENT_ONLY_KEYS: ReadonlySet<string> = new Set();

type RunStatusInput = Pick<
  PipelineRunSummary,
  "status" | "currentStepIndex" | "steps" | "pauseReason" | "pausedByUser"
>;

/** What a pipeline's parent row shows for its steps and live run; the row merges it with its own status. */
function resolveStepStatus(
  steps: ReadonlyArray<EnvironmentThreadShell>,
  run: RunStatusInput | null | undefined,
  waitOf: PipelineStepWaitOf<EnvironmentThreadShell>,
) {
  return aggregatePipelineStepStatus(steps, resolveThreadListStatus, run, waitOf);
}

/** `buildThreadListItems` with pipeline nesting and the Possibly stuck and Paused shelves. */
export function buildPipelineThreadListItems(input: {
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly messageMatches?: ThreadListMessageMatches;
  /** Titles a search also matches, by `environmentId:projectId`; leave scratch projects out. */
  readonly projectTitleByKey?: ReadonlyMap<string, string>;
  readonly environmentLabelById?: ReadonlyMap<EnvironmentId, string>;
  readonly settledLimit?: number;
  readonly now: string;
  readonly workingShelfEnabled?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly projectFolders?: ThreadListProjectFolders | null;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly selectedThreadKey?: string | null;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  /** Whether the shelf may list a settled row yet; older settled rows load in pages. */
  readonly isListedSettled?: (thread: EnvironmentThreadShell) => boolean;
  /** Settled threads in scope that are not local (older settled threads not loaded). */
  readonly unloadedSettledCount?: number;
  /** Groups toggled away from how their section starts (see threadGroupCollapseKey). */
  readonly toggledGroupKeys?: ReadonlySet<string>;
  /** Threads past the Possibly stuck threshold, as `environmentId:threadId`; see `possiblyStuckThreadKeys`. */
  readonly stuckThreadKeys?: ReadonlySet<string>;
  readonly stuckShelfExpanded?: boolean;
  readonly pausedShelfExpanded?: boolean;
  /** Live pipeline runs of every environment that offers pipelines. */
  readonly pipelineRuns?: PipelineLiveRuns;
  /** Pipeline parents (and `#earlier` folds), as `environmentId:threadId`, that list all their steps. */
  readonly expandedPipelineKeys?: ReadonlyArray<string>;
}): PipelineThreadListLayout {
  const now = input.now;
  const pending =
    input.pendingOrder == null
      ? null
      : reconcilePendingThreadOrder(
          input.pendingOrder,
          getPipelineOrderedSection({
            ...input,
            section: input.pendingOrder.section,
            pendingOrder: null,
          }),
        );
  const scopedProjectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const projectFolders = input.projectFolders ?? null;
  const workingShelfEnabled = input.workingShelfEnabled === true && projectFolders === null;
  sortSettledThreadsReusingLast ??= createMemoizedSettledThreadSorter<EnvironmentThreadShell>();
  sortSectionsReusingLast ??= createMemoizedSectionThreadSorters<EnvironmentThreadShell>();
  const isStuck = (thread: EnvironmentThreadShell) =>
    input.stuckThreadKeys?.has(threadKey(thread)) === true;
  const waitOf: PipelineStepWaitOf<EnvironmentThreadShell> = (thread) => {
    const wait = threadBackgroundWait(thread);
    return wait !== null && isStuck(thread) ? "possibly_stuck" : wait;
  };
  const partition = partitionPipelineThreadList({
    threads: input.threads,
    now,
    environmentId: input.environmentId,
    scopedProjectKeys,
    delegatedUnderParent: input.delegatedUnderParent,
    queuedThreadKeys: input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined,
    workingShelfEnabled,
    sortActiveBySend: projectFolders !== null,
    isWorking: input.isWorking,
    inboxReturnAt: input.inboxReturnAt,
    sortSettled: sortSettledThreadsReusingLast,
    sortSections: sortSectionsReusingLast,
    liveRuns: input.pipelineRuns,
    waitOf,
  });
  const { stepsByParentKey, parentKeyByStepKey } = partition;

  if (foldSearchQuery(input.searchQuery).length > 0) {
    // Searching lists every match across shelves, in the order the palette and the web sidebar
    // use. Each row keeps its shelf's look.
    const { projectTitleByKey, environmentLabelById } = input;
    const { results, contentMatches } = searchThreadList(
      filterSearchableThreads(partition.searchableThreads),
      input.searchQuery,
      input.messageMatches,
      Date.parse(now),
      {
        ...(projectTitleByKey === undefined
          ? {}
          : {
              projectTitleOf: (thread) =>
                projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
            }),
        ...(environmentLabelById === undefined
          ? {}
          : {
              environmentLabelOf: (thread) =>
                environmentLabelById.get(thread.environmentId) ?? null,
            }),
      },
    );
    const contentOnlyThreadKeys = new Set(
      contentMatches.map((thread) =>
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
    );
    // A step looks like its run's row.
    const withSteps = (threads: readonly EnvironmentThreadShell[]) =>
      threads.flatMap((thread) => [thread, ...(stepsByParentKey.get(threadKey(thread)) ?? [])]);
    const slim = new Set(withSteps([...partition.snoozedThreads, ...partition.settledThreads]));
    const snoozedThreads = new Set(withSteps(partition.snoozedThreads));
    const pinnedThreads = new Set(partition.pinnedThreads);
    return {
      items: results.map((thread, index) => ({
        thread,
        variant: slim.has(thread) ? "slim" : "card",
        snoozed: snoozedThreads.has(thread),
        pinned: pinnedThreads.has(thread),
        wokeAt: slim.has(thread) ? null : resolveThreadListWokeAt(thread, { now }),
        isLast: index === results.length - 1,
      })),
      hiddenSettledCount: 0,
      listedSettledThreads: [],
      workingCount: 0,
      workingShelfHeaderIndex: null,
      stuckCount: 0,
      stuckShelfHeaderIndex: null,
      pausedCount: 0,
      pausedShelfHeaderIndex: null,
      snoozedCount: 0,
      snoozedShelfHeaderIndex: null,
      settledCount: 0,
      settledShelfHeaderIndex: null,
      nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
      contentOnlyThreadKeys,
    };
  }

  // A pending reorder can split a group, so its members are put back together.
  const orderedPinned = adjacentGroupMembers(
    applyPendingThreadOrder(partition.pinnedThreads, "pinned", pending),
  );
  const orderedActive =
    projectFolders !== null || workingShelfEnabled
      ? partition.activeThreads
      : adjacentGroupMembers(
          applyPendingThreadOrder(partition.activeThreads, "active", pending),
          true,
        );
  const selectedThreadKey = input.selectedThreadKey ?? null;
  // An open step keeps its run's row in view, so shelves and folders look for the parent.
  const selectedRowKey =
    selectedThreadKey === null
      ? null
      : (parentKeyByStepKey.get(selectedThreadKey) ?? selectedThreadKey);
  const shelves = deriveThreadListShelves({
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    workingShelfExpanded: input.workingShelfExpanded === true,
    snoozedShelfExpanded: input.snoozedShelfExpanded === true,
    settledShelfExpanded: input.settledShelfExpanded !== false,
    workingRouteThreadKey: selectedRowKey,
    parkedRouteThreadKey: selectedRowKey,
    settledLimit: input.settledLimit ?? Number.POSITIVE_INFINITY,
    isListedSettled: input.isListedSettled,
    unloadedSettledCount: input.unloadedSettledCount,
  });
  const visibleStuck =
    input.stuckShelfExpanded === true
      ? partition.stuckThreads
      : partition.stuckThreads.filter((thread) => threadKey(thread) === selectedRowKey);

  const visiblePaused =
    input.pausedShelfExpanded === true
      ? partition.pausedThreads
      : partition.pausedThreads.filter((thread) => threadKey(thread) === selectedRowKey);

  const expandedPipelines = new Set(input.expandedPipelineKeys);
  const items: PipelineThreadListItem[] = [];
  const groupHeadings: ThreadListGroupHeadingPlacement[] = [];
  const groupIcons = threadGroupIcons(input.threads);
  // A parent's steps follow it directly, so the list reads in the order it draws. A collapsed
  // pipeline shows its progress bar instead, keeping only the open step's row.
  const pushRow = (
    thread: EnvironmentThreadShell,
    row: Omit<PipelineThreadListItem, "thread" | "isLast">,
  ) => {
    const key = threadKey(thread);
    const steps = stepsByParentKey.get(key);
    const run = livePipelineRunOf(input.pipelineRuns, thread);
    const isRun = thread.pipeline != null && thread.pipeline.stepId === null;
    const progress = isRun
      ? pipelineProgressSegments(run, steps ?? [], resolveThreadListStatus, waitOf)
      : [];
    const expanded = expandedPipelines.has(key);
    const attempts = steps === undefined ? undefined : pipelineStepAttempts(run, steps);
    const attention = isRun
      ? pipelineAttentionTargets(run, steps ?? [], resolveThreadListStatus, waitOf)
      : undefined;
    const foldKey = pipelineEarlierFoldKey(key);
    const foldExpanded = expandedPipelines.has(foldKey);
    const shown =
      attempts === undefined
        ? undefined
        : pipelineShownSteps(attempts, {
            expanded,
            foldExpanded,
            isOpen: (step) => threadKey(step) === selectedThreadKey,
          });
    items.push({
      thread,
      ...row,
      ...(isStuck(thread) ? { possiblyStuck: true } : {}),
      isLast: false,
      ...(steps === undefined && run === undefined
        ? {}
        : { stepStatus: resolveStepStatus(steps ?? [], run, waitOf) }),
      ...(progress.length === 0
        ? {}
        : { pipelineProgress: progress.map(({ stepId, status }) => ({ stepId, status })) }),
      ...(steps === undefined ? {} : { pipelineExpanded: expanded }),
      ...(attention === undefined
        ? {}
        : {
            attentionTarget: attention.target,
            ...(attention.target == null
              ? {}
              : { attentionLabel: pipelineStepLabel(input.pipelineRuns, attention.target) }),
          }),
    });
    const stepItem = (
      step: EnvironmentThreadShell,
      earlierAttempt?: number,
    ): PipelineThreadListItem => {
      const stepKey = threadKey(step);
      const attentionStatus = attention?.attentionThreads.get(stepKey);
      return {
        thread: step,
        variant: "slim",
        snoozed: false,
        pinned: false,
        wokeAt: null,
        isLast: false,
        nested: true,
        ...(isStuck(step) ? { possiblyStuck: true } : {}),
        stepLabel: pipelineStepLabel(input.pipelineRuns, step),
        ...(attentionStatus === undefined ? {} : { stepStatus: attentionStatus }),
        ...(attempts?.redoKeys.has(stepKey) ? { suppressUnseenDone: true } : {}),
        ...(earlierAttempt === undefined ? {} : { earlierAttempt }),
      };
    };
    const stepItems: PipelineThreadListItem[] = [
      ...(shown?.current.map((step) => stepItem(step)) ?? []),
      ...(shown !== undefined && shown.foldCount > 0
        ? [
            {
              thread,
              variant: "slim" as const,
              snoozed: false,
              pinned: false,
              wokeAt: null,
              isLast: false,
              nested: true,
              earlierFold: { foldKey, count: shown.foldCount, expanded: foldExpanded },
            },
          ]
        : []),
      ...(shown?.earlier.map((entry) => stepItem(entry.thread, entry.attempt)) ?? []),
    ];
    stepItems.forEach((stepEntry, index) => {
      items.push({ ...stepEntry, isLastStep: index === stepItems.length - 1 });
    });
  };
  const push = (
    section: ThreadListSection,
    listed: ReadonlyArray<EnvironmentThreadShell>,
    shape: Pick<ThreadListItem, "variant" | "snoozed" | "pinned">,
    loaded: ReadonlyArray<EnvironmentThreadShell> | null = listed,
  ) => {
    // A closed shelf keeps only the open thread. Its group cannot expand until the shelf opens.
    const grouped =
      loaded === null || shape.variant === "folder"
        ? { threads: listed, outlines: null, headings: [], ends: null, activeIds: null }
        : layoutThreadGroupSection({
            threads: listed,
            groupIcons,
            loaded,
            section,
            // Step rows shift the list, so headings are placed by row offset below.
            startIndex: 0,
            toggledGroupKeys: input.toggledGroupKeys,
            selectedThreadKey,
          });
    const offsets: number[] = [];
    for (const thread of grouped.threads) {
      offsets.push(items.length);
      pushRow(thread, {
        outline: grouped.outlines?.get(thread),
        ...(grouped.ends?.has(thread) ? { groupEnd: true } : {}),
        ...(thread.group && grouped.activeIds?.has(thread.group.id) ? { groupActive: true } : {}),
        ...shape,
        // A pinned group brings its unpinned members into Pinned.
        pinned: shape.pinned && thread.pinnedAt != null,
        wokeAt: shape.variant !== "slim" ? resolveThreadListWokeAt(thread, { now }) : null,
      });
    }
    offsets.push(items.length);
    groupHeadings.push(
      ...grouped.headings.map((placement) => ({ ...placement, index: offsets[placement.index]! })),
    );
    return offsets;
  };
  push("pinned", orderedPinned, { variant: "card", snoozed: false, pinned: true });
  const activeStart = items.length;
  const builtFolders =
    projectFolders === null
      ? null
      : buildProjectFolderSections({
          projectFolders,
          activeThreads: orderedActive,
          startIndex: activeStart,
          selectedThreadKey: selectedRowKey,
        });
  // Where each active row starts, so folders can count the step rows drawn under a run.
  const activeOffsets = builtFolders
    ? push("active", builtFolders.visibleThreads, {
        variant: "folder",
        snoozed: false,
        pinned: false,
      })
    : push("active", orderedActive, { variant: "card", snoozed: false, pinned: false });
  const folders =
    builtFolders?.folders.map((folder) => {
      const first = folder.startIndex - activeStart;
      const startIndex = activeOffsets[first]!;
      return {
        ...folder,
        startIndex,
        rowCount: activeOffsets[first + folder.rowCount]! - startIndex,
      };
    }) ?? null;
  const workingShelfHeaderIndex = shelves.workingCount > 0 ? items.length : null;
  push(
    "working",
    shelves.visibleWorkingThreads,
    { variant: "card", snoozed: false, pinned: false },
    input.workingShelfExpanded ? partition.workingThreads : null,
  );
  const stuckShelfHeaderIndex = partition.stuckThreads.length > 0 ? items.length : null;
  push("working", visibleStuck, { variant: "card", snoozed: false, pinned: false }, null);
  const pausedShelfHeaderIndex = partition.pausedThreads.length > 0 ? items.length : null;
  push("working", visiblePaused, { variant: "card", snoozed: false, pinned: false }, null);
  const snoozedShelfHeaderIndex = shelves.snoozedCount > 0 ? items.length : null;
  push(
    "snoozed",
    shelves.visibleSnoozedThreads,
    { variant: "slim", snoozed: true, pinned: false },
    input.snoozedShelfExpanded ? partition.snoozedThreads : null,
  );
  const settledShelfHeaderIndex = shelves.settledCount > 0 ? items.length : null;
  push(
    "settled",
    shelves.renderedSettledThreads,
    { variant: "slim", snoozed: false, pinned: false },
    input.settledShelfExpanded !== false ? partition.settledThreads : null,
  );
  const last = items.at(-1);
  if (last) {
    items[items.length - 1] = { ...last, isLast: true };
  }
  return {
    items,
    projectFolders: folders,
    hiddenSettledCount: shelves.hiddenSettledCount,
    listedSettledThreads: shelves.listedSettledThreads,
    workingCount: shelves.workingCount,
    workingShelfHeaderIndex,
    stuckCount: partition.stuckThreads.length,
    stuckShelfHeaderIndex,
    pausedCount: partition.pausedThreads.length,
    pausedShelfHeaderIndex,
    snoozedCount: shelves.snoozedCount,
    snoozedShelfHeaderIndex,
    settledCount: shelves.settledCount,
    settledShelfHeaderIndex,
    nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
    contentOnlyThreadKeys: NO_CONTENT_ONLY_KEYS,
    groupHeadings,
  };
}
