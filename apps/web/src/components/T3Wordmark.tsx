import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 100 60" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M10 0H42V60H0V36H12V48H30V12H10Z M54 0H66V24H82V0H94V24H100V36H94V60H82V36H54Z"
        fill="currentColor"
      />
    </svg>
  );
}
