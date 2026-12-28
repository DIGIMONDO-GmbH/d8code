import { T, useGT } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";
import { memo } from "react";

import {
  useEnvironmentPauseControls,
  useSetEnvironmentPaused,
} from "../environmentPause/useEnvironmentPause";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Says which environments are paused; nothing runs there until someone resumes. */
export const SidebarEnvironmentPauseBanner = memo(function SidebarEnvironmentPauseBanner() {
  const gt = useGT();
  const controls = useEnvironmentPauseControls();
  const setPaused = useSetEnvironmentPaused();
  return controls
    .filter((control) => control.paused)
    .map((control) => (
      <div
        key={control.environmentId}
        data-environment-paused={control.environmentId}
        className="flex min-w-0 items-center gap-2 rounded-md border border-warning/40 bg-warning/10 py-1 pr-1 pl-2 text-xs"
      >
        <PauseIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
        <span className="line-clamp-2 min-w-0 flex-1 break-words">
          {controls.length > 1
            ? gt`${{ environment: control.label }} is paused`
            : gt`Environment paused`}
        </span>
        {!control.connected ? (
          <span className="shrink-0 pr-1 text-muted-foreground">{gt`Unavailable`}</span>
        ) : control.canOperate ? (
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Resume agents on ${{ environment: control.label }}`}
            disabled={control.busy}
            onClick={() => void setPaused(control, false)}
          >
            <T>Resume</T>
          </Button>
        ) : null}
      </div>
    ));
});

/** Pause or resume; with several environments it asks which. */
export const SidebarEnvironmentPauseButton = memo(function SidebarEnvironmentPauseButton() {
  const gt = useGT();
  const controls = useEnvironmentPauseControls();
  const setPaused = useSetEnvironmentPaused();
  if (!controls.some((control) => control.canOperate)) return null;
  const only = controls.length === 1 ? controls[0]! : null;
  if (only !== null) {
    const label = only.paused ? gt`Resume agents` : gt`Pause all agents`;
    return (
      <SidebarMenuItem className="shrink-0">
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={label}
              disabled={!only.connected || only.busy}
              onClick={() => void setPaused(only, !only.paused)}
              size="icon"
            >
              {only.paused ? <PlayIcon /> : <PauseIcon />}
            </SidebarMenuButton>
          }
          label={label}
        />
      </SidebarMenuItem>
    );
  }
  return (
    <SidebarMenuItem className="shrink-0">
      <Popover>
        <PopoverTrigger
          render={<SidebarMenuButton aria-label={gt`Pause or resume agents`} size="icon" />}
        >
          <PauseIcon />
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" padding="compact">
          <div className="w-72 max-w-full">
            <PopoverTitle>
              <T>Pause or resume agents</T>
            </PopoverTitle>
            <ul className="mt-2 flex max-h-60 flex-col gap-1 overflow-y-auto">
              {controls.map((control) => (
                <li key={control.environmentId} className="flex min-w-0 items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate">{control.label}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {!control.connected
                      ? gt`Unavailable`
                      : control.paused
                        ? gt({ context: "environment state" })`Paused`
                        : gt({ context: "environment state" })`Running`}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={
                      control.paused
                        ? gt`Resume agents on ${{ environment: control.label }}`
                        : gt`Pause all agents on ${{ environment: control.label }}`
                    }
                    disabled={!control.connected || !control.canOperate || control.busy}
                    onClick={() => void setPaused(control, !control.paused)}
                  >
                    {control.paused ? gt`Resume` : gt({ context: "action" })`Pause`}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
});
