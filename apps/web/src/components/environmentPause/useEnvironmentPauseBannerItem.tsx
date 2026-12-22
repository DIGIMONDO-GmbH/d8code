import { T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { PauseIcon } from "lucide-react";

import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { useEnvironmentPauseControls, useSetEnvironmentPaused } from "./useEnvironmentPause";

/** Says at the composer why nothing runs; the sidebar's banner is out of sight when it is closed. */
export function useEnvironmentPauseBannerItem(
  environmentId: EnvironmentId,
): ComposerBannerStackItem | null {
  const control = useEnvironmentPauseControls().find(
    (entry) => entry.environmentId === environmentId,
  );
  const setPaused = useSetEnvironmentPaused();
  if (!control?.paused) return null;
  return {
    id: "environment-paused",
    group: "environment",
    variant: "warning",
    icon: <PauseIcon aria-hidden />,
    title: <T>Environment paused</T>,
    actions:
      control.canOperate && control.connected ? (
        <Button size="xs" variant="outline" onClick={() => void setPaused(control, false)}>
          <T>Resume</T>
        </Button>
      ) : undefined,
  };
}
