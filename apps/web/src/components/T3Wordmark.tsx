import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 100 60" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M0 0H32L42 10V50L32 60H0Z M12 12V48H27L30 45V15L27 12Z M60 0H94L100 6V24L94 30L100 36V54L94 60H60L54 54V36L60 30L54 24V6Z M66 12V24H88V12Z M66 36V48H88V36Z"
        fill="currentColor"
      />
    </svg>
  );
}
