import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 100 / 60;
  return (
    <Svg
      accessibilityLabel="J4"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 100 60"
    >
      <ThemedPath
        d="M10 0H42V60H0V36H12V48H30V12H10Z M54 0H66V24H82V0H94V24H100V36H94V60H82V36H54Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
