import type {
  EnvironmentId,
  LinearAgentListMachinesResult,
  LinearAgentMachine,
  LinearAgentStatus,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { linearAgentEnvironment } from "../../state/linearAgent";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { linearAgentFailureText } from "./linearAgentShared";

type Machines =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: LinearAgentListMachinesResult }
  | { readonly kind: "failed"; readonly message: string };

/** Which linked machines take chats from Linear; the least busy one gets each new chat. */
export function LinearAgentMachines(props: {
  readonly environmentId: EnvironmentId;
  readonly status: LinearAgentStatus;
  readonly disabled: boolean;
}) {
  // Refresh mounts the list again, which probes the machines again.
  const [refreshes, setRefreshes] = useState(0);
  return (
    <MachineList
      key={`${props.environmentId}:${refreshes}`}
      {...props}
      onRefresh={() => setRefreshes((count) => count + 1)}
    />
  );
}

function MachineList({
  environmentId,
  status,
  disabled,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: LinearAgentStatus;
  readonly disabled: boolean;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const listMachines = useAtomCommand(linearAgentEnvironment.listMachines, {
    reportFailure: false,
  });
  const setMachines = useAtomCommand(linearAgentEnvironment.setMachines, {
    reportFailure: false,
  });
  const [machines, setMachinesState] = useState<Machines>({ kind: "loading" });
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the host to probe its linked machines, an external fetch.
  useEffect(() => {
    let cancelled = false;
    void listMachines({ environmentId, input: {} }).then((result) => {
      if (cancelled) return;
      setMachinesState(
        result._tag === "Success"
          ? { kind: "ready", value: result.value }
          : { kind: "failed", message: linearAgentFailureText(result, "") },
      );
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `listMachines` is a new closure each render; the host is the real input.
  }, [environmentId]);

  const toggle = async (machine: LinearAgentMachine, on: boolean) => {
    setFailure(null);
    setBusy(true);
    const next = on
      ? [...status.machineIds, machine.environmentId]
      : status.machineIds.filter((id) => id !== machine.environmentId);
    const result = await setMachines({ environmentId, input: { environmentIds: next } });
    setBusy(false);
    if (result._tag !== "Success") {
      setFailure(linearAgentFailureText(result, gt`Could not save the machines.`));
    }
  };

  return (
    <div className="space-y-2" data-testid="linear-agent-machines">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-medium">
          <T>Machines</T>
        </h4>
        <Button size="xs" variant="ghost" onClick={onRefresh}>
          <T>Refresh</T>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Each new chat from Linear runs on the least busy machine below. Pipelines always run on
          this machine. A linked machine needs full access, and clones a project it does not have
          yet.
        </T>
      </p>
      {machines.kind === "loading" ? (
        <Skeleton className="h-8 w-full" />
      ) : machines.kind === "failed" ? (
        <p className="text-xs text-destructive">
          {machines.message || gt`Could not list the linked machines.`}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          <li className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs">
            <span className="min-w-0 truncate">
              <span className="font-medium">
                <T>This machine</T>
              </span>
              <span className="text-muted-foreground">
                {" · "}
                {gt`${{ count: machines.value.hereActiveSessions }} active`}
              </span>
            </span>
            <Switch checked disabled aria-label={gt`This machine takes chats`} />
          </li>
          {machines.value.machines.map((machine) => {
            const selected = status.machineIds.includes(machine.environmentId);
            return (
              <li
                key={machine.environmentId}
                className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{machine.label}</span>
                  <MachineBadge machine={machine} />
                  <span className="text-muted-foreground">
                    {gt`${{ count: machine.activeSessions }} active`}
                  </span>
                </span>
                <Switch
                  checked={selected}
                  disabled={disabled || busy || (!selected && !machine.fullAccess)}
                  aria-label={gt`${{ machine: machine.label }} takes chats`}
                  onCheckedChange={(checked) => void toggle(machine, Boolean(checked))}
                />
              </li>
            );
          })}
        </ul>
      )}
      {machines.kind === "ready" && machines.value.machines.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No linked machines yet.{" "}
            <Link to="/settings/connections" className="underline">
              Link one in Connections
            </Link>{" "}
            with full access to share the work.
          </T>
        </p>
      ) : null}
      {failure ? <p className="text-xs text-destructive">{failure}</p> : null}
    </div>
  );
}

function MachineBadge({ machine }: { readonly machine: LinearAgentMachine }) {
  if (!machine.fullAccess) {
    return (
      <Badge variant="warning" size="sm">
        <T>Needs full access</T>
      </Badge>
    );
  }
  if (machine.status === "reachable") {
    return (
      <Badge variant="success" size="sm">
        <T>Reachable</T>
      </Badge>
    );
  }
  return (
    <Badge variant="error" size="sm">
      {machine.status === "expired" ? <T>Link expired</T> : <T>Unreachable</T>}
    </Badge>
  );
}
