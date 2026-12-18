import type { SVGProps } from "react";
import { PRODUCT_IDENTITY } from "@/lib/brand";
import { cn } from "@/lib/utils";

interface RevfolioMarkProps extends SVGProps<SVGSVGElement> {
  monochrome?: boolean;
  decorative?: boolean;
}

export function RevfolioMark({
  className,
  monochrome = false,
  decorative = true,
  ...props
}: RevfolioMarkProps) {
  const a11yProps = decorative
    ? { "aria-hidden": true as const }
    : { role: "img" as const, "aria-label": PRODUCT_IDENTITY.name };

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      fill="none"
      className={cn("shrink-0", className)}
      {...a11yProps}
      {...props}
    >
      <path
        d="M8.5 5.5h10.5l5.5 5.5v14a1.5 1.5 0 0 1-1.5 1.5H8.5A1.5 1.5 0 0 1 7 25V7a1.5 1.5 0 0 1 1.5-1.5Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M19 5.5V11h5.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.65"
      />
      <path
        d="M13 11.5v10.5M13 17c0-1.75 1.9-3 4.75-3H19"
        stroke={monochrome ? "currentColor" : "var(--primary-text)"}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="13"
        cy="11"
        r="1.9"
        fill={monochrome ? "currentColor" : "var(--primary-text)"}
      />
      <circle cx="13" cy="22" r="1.9" fill="currentColor" />
      <circle
        cx="19.5"
        cy="14"
        r="1.9"
        fill={monochrome ? "currentColor" : "var(--primary-text)"}
      />
    </svg>
  );
}
