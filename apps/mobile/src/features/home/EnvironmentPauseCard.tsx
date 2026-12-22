import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { choose } from "../../components/ui/Dialog";
import {
  useEnvironmentPauseControls,
  useSetEnvironmentPaused,
} from "../environment-pause/useEnvironmentPause";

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
      controls.map((control) => ({
        text: !control.connected
          ? gt`${{ environment: control.label }} is unavailable`
          : control.paused
            ? gt`Resume agents on ${{ environment: control.label }}`
            : gt`Pause all agents on ${{ environment: control.label }}`,
        onPress: () => {
          if (control.connected && control.canOperate) setPaused(control, !control.paused);
        },
      })),
    );
  return (
    <View className="gap-2 px-4 pb-2">
      {paused.map((control) => (
        <View
          key={control.environmentId}
          accessibilityRole="summary"
          className="flex-row items-center gap-2 rounded-2xl border border-border bg-card px-3.5 py-2"
        >
          <SymbolView name="pause.fill" size={14} tintColorClassName="accent-foreground-muted" />
          <AppText textRole="footnote" className="min-w-0 flex-1 font-t3-medium text-foreground">
            {controls.length > 1
              ? gt`${{ environment: control.label }} is paused`
              : gt`Environment paused`}
          </AppText>
          {control.canOperate && control.connected ? (
            <Button size="compact" label={gt`Resume`} onPress={() => setPaused(control, false)} />
          ) : null}
        </View>
      ))}
      {operable.length > 0 && !(only !== null && only.paused) ? (
        <Pressable
          accessibilityRole="button"
          disabled={only !== null && !only.connected}
          onPress={() => (only === null ? chooseEnvironment() : setPaused(only, true))}
          className="flex-row items-center gap-1.5 self-end py-1 active:opacity-70"
        >
          <SymbolView name="pause.fill" size={12} tintColorClassName="accent-foreground-muted" />
          <AppText textRole="caption" className="text-foreground-muted">
            {only === null ? <T>Pause or resume agents</T> : <T>Pause all agents</T>}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}
