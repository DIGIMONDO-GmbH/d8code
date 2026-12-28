import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { PauseIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadShellSelector } from "../../state/entities";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { useEnvironmentPauseControls, useSetEnvironmentPaused } from "./useEnvironmentPause";

/** Says at the composer why nothing runs; the sidebar's banner is out of sight when it is closed. */
export function useEnvironmentPauseBannerItem(
  threadRef: ScopedThreadRef,
  /** Stops the thread's own run, so resuming the environment leaves it stopped. */
  stopThread: () => Promise<void>,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const control = useEnvironmentPauseControls().find(
    (entry) => entry.environmentId === threadRef.environmentId,
  );
  const held = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.pausedByEnvironment === true,
  );
  const setPaused = useSetEnvironmentPaused();
  const [stopping, setStopping] = useState(false);
  if (!control?.paused) return null;
  return {
    id: "environment-paused",
    group: "environment",
    variant: "warning",
    icon: <PauseIcon aria-hidden />,
    title: <T>Environment paused</T>,
    actions:
      control.canOperate && control.connected ? (
        <>
          {held ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                void stopThread().finally(() => setStopping(false));
              }}
            >
              <T>Stop chat</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            aria-label={gt`Resume agents on ${{ environment: control.label }}`}
            disabled={control.busy}
            onClick={() => void setPaused(control, false)}
          >
            <T>Resume</T>
          </Button>
        </>
      ) : undefined,
  };
}
