import type { EnvironmentPauseControl } from "@t3tools/client-runtime/environment-pause";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { choose } from "../../components/ui/Dialog";
import { useQuietThreadShellSelector } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useEnvironmentPauseControls,
  useSetEnvironmentPaused,
} from "../environment-pause/useEnvironmentPause";

function PausedRow(props: {
  readonly control: EnvironmentPauseControl;
  readonly label: string;
  readonly onResume: () => void;
  /** Stops the thread the pause holds, so resuming leaves it stopped. */
  readonly stop?: { readonly pending: boolean; readonly run: () => void } | undefined;
}) {
  const gt = useGT();
  return (
    <View
      accessibilityRole="summary"
      className="flex-row flex-wrap items-center gap-2 rounded-2xl border border-border bg-card px-3.5 py-2"
    >
      <SymbolView name="pause.fill" size={14} tintColorClassName="accent-foreground-muted" />
      <AppText textRole="footnote" className="min-w-[120px] flex-1 font-t3-medium text-foreground">
        {props.label}
      </AppText>
      {!props.control.connected ? (
        <AppText textRole="footnote" className="text-foreground-muted">
          {gt`Unavailable`}
        </AppText>
      ) : props.control.canOperate ? (
        <>
          {props.stop ? (
            <Button
              size="compact"
              tone="text"
              label={gt`Stop chat`}
              disabled={props.stop.pending}
              onPress={props.stop.run}
            />
          ) : null}
          <Button
            size="compact"
            label={gt`Resume`}
            accessibilityLabel={gt`Resume agents on ${{ environment: props.control.label }}`}
            disabled={props.control.busy}
            onPress={props.onResume}
          />
        </>
      ) : null}
    </View>
  );
}

/** The thread's own notice: its queued work waits because the environment is paused. */
export function ThreadEnvironmentPauseCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const { environmentId, threadRef } = props;
  const gt = useGT();
  const control = useEnvironmentPauseControls().find(
    (entry) => entry.environmentId === environmentId,
  );
  const held = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.pausedByEnvironment === true,
  );
  const setPaused = useSetEnvironmentPaused();
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, "thread interrupt");
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    if (threadRef === null) return;
    setStopping(true);
    void interruptThreadTurn({
      environmentId,
      input: { threadId: threadRef.threadId },
    }).finally(() => setStopping(false));
  };
  if (!control?.paused) return null;
  return (
    <View className="px-4 pb-2">
      <PausedRow
        control={control}
        label={gt`Environment paused`}
        onResume={() => setPaused(control, false)}
        stop={held ? { pending: stopping, run: stop } : undefined}
      />
    </View>
  );
}

/** Says which environments are paused, and holds Home's own pause control. */
export function EnvironmentPauseCard() {
  const gt = useGT();
  const controls = useEnvironmentPauseControls();
  const setPaused = useSetEnvironmentPaused();
  const operable = controls.filter((control) => control.canOperate);
  const paused = controls.filter((control) => control.paused);
  if (operable.length === 0 && paused.length === 0) return null;
  const only = controls.length === 1 ? controls[0]! : null;
  const chooseEnvironment = () =>
    void choose(
      gt`Pause or resume agents`,
      operable.map((control) => ({
        text: !control.connected
          ? gt`${{ environment: control.label }} is unavailable`
          : control.paused
            ? gt`Resume agents on ${{ environment: control.label }}`
            : gt`Pause all agents on ${{ environment: control.label }}`,
        onPress: () => {
          if (control.connected) setPaused(control, !control.paused);
        },
      })),
    );
  return (
    <View className="gap-2 px-4 pb-2">
      {paused.map((control) => (
        <PausedRow
          key={control.environmentId}
          control={control}
          label={
            controls.length > 1
              ? gt`${{ environment: control.label }} is paused`
              : gt`Environment paused`
          }
          onResume={() => setPaused(control, false)}
        />
      ))}
      {operable.length > 0 && !(only !== null && only.paused) ? (
        <Pressable
          accessibilityRole="button"
          disabled={only !== null && (!only.connected || only.busy)}
          onPress={() => (only === null ? chooseEnvironment() : setPaused(only, true))}
          // A tall row, not hitSlop, which the parent's bounds would clip.
          className="min-h-11 flex-row items-center gap-1.5 self-end pl-4 active:opacity-70 disabled:opacity-40"
        >
          <SymbolView name="pause.fill" size={12} tintColorClassName="accent-foreground-muted" />
          <AppText textRole="caption" className="text-foreground-muted">
            {only === null ? <T>Pause or resume agents</T> : <T>Pause all agents</T>}
          </AppText>
          {only !== null && !only.connected ? (
            <AppText textRole="caption" className="text-foreground-muted">
              {gt`Unavailable`}
            </AppText>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}
