import { useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { registerCommands } from "../../shortcuts/dispatcher";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { useEnvironmentPauseControls, useSetEnvironmentPaused } from "./useEnvironmentPause";

/** The bindable shortcut: the open thread's environment, else this app's own. */
export function EnvironmentPauseCommand() {
  const routeTarget = useParams({ strict: false, select: resolveThreadRouteTarget });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const controls = useEnvironmentPauseControls();
  const setPaused = useSetEnvironmentPaused();

  const toggle = useEffectEvent((event: KeyboardEvent) => {
    const environmentId =
      routeTarget?.kind === "server" ? routeTarget.threadRef.environmentId : primaryEnvironmentId;
    const control =
      controls.find((entry) => entry.environmentId === environmentId) ??
      (controls.length === 1 ? controls[0] : undefined);
    if (!control?.canOperate || !control.connected || control.busy) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void setPaused(control, !control.paused);
    return true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the shortcut with the app's keyboard dispatcher
  useEffect(() => registerCommands({ "environment.togglePause": (event) => toggle(event) }), []);

  return null;
}
