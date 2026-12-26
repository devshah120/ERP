import { useId } from "react";

/**
 * The Staffloom mark: an S drawn as one thread, with a person (a dot) at each
 * end. The browser and home-screen icons in src/app (favicon.ico, icon.png,
 * apple-icon.png) are this drawing on a white tile, written by
 * scripts/make-icons.mjs: change the geometry in both. Decorative: the name
 * next to it, or the link around it, says Staffloom.
 */
export function StaffloomMark({ className }: { className?: string }) {
  // Each mark needs its own gradient: one inside a hidden element can't be relied on elsewhere.
  const thread = useId();
  return (
    <svg className={className} viewBox="4 5 56 54" aria-hidden focusable="false">
      <defs>
        <linearGradient id={thread} gradientUnits="userSpaceOnUse" x1="0" y1="4" x2="0" y2="60">
          <stop offset="0" stopColor="#00b0ff" />
          <stop offset="1" stopColor="#1e50eb" />
        </linearGradient>
      </defs>
      <path
        fill="none"
        stroke={`url(#${thread})`}
        strokeWidth="11"
        strokeLinecap="round"
        d="M38 13H23a9.5 9.5 0 0 0 0 19H41a9.5 9.5 0 0 1 0 19H26"
      />
      <circle cx="53" cy="13" r="6.5" fill="#0b2563" />
      <circle cx="11" cy="51" r="6.5" fill="#0b2563" />
    </svg>
  );
}

/** Mark and name side by side; sized by the surrounding font size. `onDark` puts the mark on a white tile. */
export default function StaffloomLogo({ onDark = false }: { onDark?: boolean }) {
  return (
    <span className={`nxLogo ${onDark ? "nxLogoOnDark" : ""}`}>
      <span className="nxLogoMark">
        <StaffloomMark />
      </span>
      Staffloom
    </span>
  );
}
