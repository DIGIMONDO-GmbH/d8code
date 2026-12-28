import type { EnvironmentPauseControl } from "@t3tools/client-runtime/environment-pause";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { setEnvironmentPaused, useEnvironmentPauseControls } from "../../state/environmentPause.ts";
import { stopThread } from "../../state/threadRun.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

function offersPause(controls: ReadonlyArray<EnvironmentPauseControl>): boolean {
  if (!controls.some((control) => control.canOperate)) return false;
  return !(controls.length === 1 && controls[0]!.paused);
}

/** What the card shows, as a string: the list row changes, and re-measures, only when it does. */
export function environmentPauseSignature(
  controls: ReadonlyArray<EnvironmentPauseControl>,
): string {
  if (!offersPause(controls) && !controls.some((control) => control.paused)) return "";
  return controls
    .map(
      (control) =>
        `${control.environmentId}:${control.label}:${control.paused}:${control.connected}:${control.canOperate}:${control.busy}`,
    )
    .join("\n");
}

function RowAction(props: {
  readonly label: string;
  readonly color: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      layout={{ minHeight: 44, justifyContent: "center", paddingLeft: 8, paddingRight: 8 }}
      style={{ opacity: props.disabled ? 0.5 : 1 }}
    >
      <Text fontSize={13} fontWeight="semibold" color={props.color}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function PausedRow(props: {
  readonly control: EnvironmentPauseControl;
  readonly label: string;
  readonly muted: string;
  /** Stops the thread the pause holds, so resuming leaves it stopped. */
  readonly stop?: { readonly pending: boolean; readonly run: () => void } | undefined;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <View
      layout={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        minHeight: 48,
        borderWidth: 1,
        paddingLeft: 14,
        paddingRight: 6,
      }}
      style={{ background: theme.card, borderColor: theme.border, cornerRadius: 16 }}
    >
      <Icon name="pause" size={14} color={props.muted} />
      <Text
        fontSize={13}
        fontWeight="medium"
        color={theme.foreground}
        numberOfLines={2}
        layout={{ flex: 1, minWidth: 120 }}
      >
        {props.label}
      </Text>
      {!props.control.connected ? (
        <Text fontSize={13} color={props.muted} layout={{ paddingRight: 8 }}>
          {m(msg("Unavailable"))}
        </Text>
      ) : props.control.canOperate ? (
        <>
          {props.stop ? (
            <RowAction
              label={m(msg("Stop chat"))}
              color={theme.secondary}
              disabled={props.stop.pending}
              onPress={props.stop.run}
            />
          ) : null}
          <RowAction
            label={m(msg("Resume"))}
            color={theme.foreground}
            disabled={props.control.busy}
            onPress={() => void setEnvironmentPaused(props.control, false)}
          />
        </>
      ) : null}
    </View>
  );
}

/** The thread's own notice: its queued work waits because the environment is paused. */
export function ThreadEnvironmentPauseCard(props: {
  readonly threadRef: ScopedThreadRef;
  /** The pause stopped this thread's turn, which goes on when the environment resumes. */
  readonly held: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const control = useEnvironmentPauseControls().find(
    (entry) => entry.environmentId === props.threadRef.environmentId,
  );
  const [stopping, setStopping] = useState(false);
  if (!control?.paused) return null;
  const stop = () => {
    setStopping(true);
    void stopThread(props.threadRef).finally(() => setStopping(false));
  };
  return (
    <PausedRow
      control={control}
      label={m(msg("Environment paused"))}
      muted={theme.muted}
      stop={props.held ? { pending: stopping, run: stop } : undefined}
    />
  );
}

/** apps/mobile's EnvironmentPauseCard: paused environments, and Home's own pause control. */
export function EnvironmentPauseCard(props: {
  readonly controls: ReadonlyArray<EnvironmentPauseControl>;
  readonly sidebarPane: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { controls } = props;
  const muted = props.sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  const inset = props.sidebarPane ? 8 : 16;
  // Always a row in the list: one inserted later lands above the scroll position, out of view.
  if (environmentPauseSignature(controls) === "") return <View layout={{ height: 1 }} />;
  const only = controls.length === 1 ? controls[0]! : null;
  const label = only === null ? m(msg("Pause or resume agents")) : m(msg("Pause all agents"));
  const chipDisabled = only !== null && (!only.connected || only.busy);
  const chip = (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 44,
        paddingLeft: 16,
      }}
      style={{ opacity: chipDisabled ? 0.5 : 1 }}
    >
      <Icon name="pause" size={12} color={muted} />
      <Text fontSize={12} color={muted}>
        {label}
      </Text>
      {only !== null && !only.connected ? (
        <Text fontSize={12} color={muted}>
          {m(msg("Unavailable"))}
        </Text>
      ) : null}
    </View>
  );
  return (
    <View
      layout={{
        gap: 8,
        paddingLeft: inset,
        paddingRight: inset,
        paddingTop: 8,
        paddingBottom: offersPause(controls) ? 0 : 8,
      }}
    >
      {controls
        .filter((control) => control.paused)
        .map((control) => (
          <PausedRow
            key={control.environmentId}
            control={control}
            label={
              only === null
                ? m(msg`${{ environment: control.label }} is paused`)
                : m(msg("Environment paused"))
            }
            muted={muted}
          />
        ))}
      {offersPause(controls) ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          {only === null ? (
            <View>
              {chip}
              <MenuOverlay
                accessibilityTitle={label}
                items={controls.map((control) => ({
                  id: control.environmentId,
                  group: "environments",
                  on: false,
                  title: control.paused
                    ? m(msg`Resume agents on ${{ environment: control.label }}`)
                    : m(msg`Pause all agents on ${{ environment: control.label }}`),
                  subtitle: !control.connected
                    ? m(msg("Unavailable"))
                    : control.paused
                      ? m(msg({ context: "environment state" })`Paused`)
                      : m(msg({ context: "environment state" })`Running`),
                  disabled: !control.connected || !control.canOperate || control.busy,
                }))}
                onSelect={(id) => {
                  const control = controls.find((entry) => entry.environmentId === id);
                  if (control) void setEnvironmentPaused(control, !control.paused);
                }}
              />
            </View>
          ) : (
            <Pressable
              disabled={chipDisabled}
              onPress={() => void setEnvironmentPaused(only, true)}
            >
              {chip}
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}
