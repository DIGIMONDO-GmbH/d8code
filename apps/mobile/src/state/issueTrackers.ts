import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react-native";
import {
  createIssueTrackerEnvironmentAtoms,
  createMergedIssueTrackerConnectionsAtoms,
} from "@t3tools/client-runtime/state/issue-trackers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { formatEnvironmentQueryError } from "./query";

export const issueTrackerEnvironment = createIssueTrackerEnvironmentAtoms(connectionAtomRuntime);

const mergedConnections = createMergedIssueTrackerConnectionsAtoms(
  issueTrackerEnvironment.connections,
);

/** Every environment's standalone trackers, read together for the teams Issues can browse. */
export function useIssueTrackerConnections(environmentIds: ReadonlyArray<EnvironmentId>) {
  const { failure, ...view } = useAtomValue(mergedConnections.atom(environmentIds));
  const m = useMessages();
  return {
    ...view,
    error: failure === null ? null : formatEnvironmentQueryError(failure, m),
    refresh: () => mergedConnections.refresh(appAtomRegistry, environmentIds),
  };
}
