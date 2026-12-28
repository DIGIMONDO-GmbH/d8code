import { useAtomValue } from "@effect/atom-react";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListGroupHeading } from "@t3tools/client-runtime/state/thread-list";
import { withPipelineExpanded } from "@t3tools/client-runtime/state/pipeline-nesting";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

// Pipelines start collapsed, so only the latest expansions are worth keeping.
const MAX_EXPANDED_PIPELINES = 200;
const NO_EXPANDED_PIPELINES: readonly string[] = [];

export function useThreadListShelfPreferences() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled !== false;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const boringSidebarEnabled = loaded && preferencesResult.value.boringSidebarEnabled === true;
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const toggledGroups = loaded ? preferencesResult.value.threadListToggledGroups : null;
  const toggledGroupKeys = useMemo(() => new Set(toggledGroups ?? []), [toggledGroups]);
  const stuckShelfExpanded =
    loaded && preferencesResult.value.threadListStuckShelfExpanded === true;
  const pausedShelfExpanded =
    loaded && preferencesResult.value.threadListPausedShelfExpanded === true;
  const expandedPipelineKeys =
    (loaded ? preferencesResult.value.threadListExpandedPipelines : undefined) ??
    NO_EXPANDED_PIPELINES;

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };
  const toggleProjectFolder = (folderKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedProjectFolders ?? []);
        if (!next.delete(folderKey)) next.add(folderKey);
        return { threadListCollapsedProjectFolders: [...next] };
      },
    });
  };
  const toggleStuckShelf = () => {
    if (!loaded) return;
    savePreferences({
      transform: (current) => ({
        threadListStuckShelfExpanded: current.threadListStuckShelfExpanded !== true,
      }),
    });
  };
  const togglePausedShelf = () => {
    if (!loaded) return;
    savePreferences({
      transform: (current) => ({
        threadListPausedShelfExpanded: current.threadListPausedShelfExpanded !== true,
      }),
    });
  };
  const togglePipelineExpanded = (threadKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const keys = current.threadListExpandedPipelines ?? [];
        return {
          threadListExpandedPipelines: withPipelineExpanded(
            keys,
            threadKey,
            !keys.includes(threadKey),
            MAX_EXPANDED_PIPELINES,
          ),
        };
      },
    });
  };

  const toggleThreadGroup = ({ section, group }: ThreadListGroupHeading) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListToggledGroups: toggleThreadGroupCollapse(
          current.threadListToggledGroups ?? [],
          section,
          group.id,
        ),
      }),
    });
  };

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    stuckShelfExpanded,
    pausedShelfExpanded,
    expandedPipelineKeys,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
    toggleStuckShelf,
    togglePausedShelf,
    togglePipelineExpanded,
  } as const;
}
