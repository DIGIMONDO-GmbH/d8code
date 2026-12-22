import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import {
  type EnvironmentPauseControl,
  setEnvironmentPaused,
  useEnvironmentPauseControls,
} from "../../state/environmentPause.ts";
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
        `${control.environmentId}:${control.label}:${control.paused}:${control.connected}:${control.canOperate}`,
    )
    .join("\n");
}

function PausedRow(props: {
  readonly control: EnvironmentPauseControl;
  readonly label: string;
  readonly muted: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderWidth: 1,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 8,
        paddingBottom: 8,
      }}
      style={{ background: theme.card, borderColor: theme.border, cornerRadius: 16 }}
    >
      <Icon name="pause" size={14} color={props.muted} />
      <Text
        fontSize={13}
        fontWeight="medium"
        color={theme.foreground}
        numberOfLines={2}
        layout={{ flex: 1, minWidth: 0 }}
      >
        {props.label}
      </Text>
      {!props.control.connected ? (
        <Text fontSize={13} color={props.muted}>
          {m(msg("Unavailable"))}
        </Text>
      ) : props.control.canOperate ? (
        <Pressable
          onPress={() => void setEnvironmentPaused(props.control, false)}
          layout={{ paddingTop: 8, paddingBottom: 8, paddingLeft: 8 }}
        >
          <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Resume"))}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The thread's own notice: its queued work waits because the environment is paused. */
export function ThreadEnvironmentPauseCard(props: { readonly environmentId: EnvironmentId }) {
  const theme = useTheme();
  const m = useMessages();
  const control = useEnvironmentPauseControls().find(
    (entry) => entry.environmentId === props.environmentId,
  );
  if (!control?.paused) return null;
  return <PausedRow control={control} label={m(msg("Environment paused"))} muted={theme.muted} />;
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
  const chip = (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingTop: 4,
        paddingBottom: 4,
      }}
    >
      <Icon name="pause" size={12} color={muted} />
      <Text fontSize={12} color={muted}>
        {label}
      </Text>
    </View>
  );
  return (
    <View
      layout={{ gap: 8, paddingLeft: inset, paddingRight: inset, paddingTop: 8, paddingBottom: 8 }}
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
                  disabled: !control.connected || !control.canOperate,
                }))}
                onSelect={(id) => {
                  const control = controls.find((entry) => entry.environmentId === id);
                  if (control) void setEnvironmentPaused(control, !control.paused);
                }}
              />
            </View>
          ) : (
            <Pressable
              onPress={() => {
                if (only.connected) void setEnvironmentPaused(only, true);
              }}
            >
              {chip}
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}
