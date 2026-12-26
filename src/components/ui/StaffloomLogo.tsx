import { useId } from "react";

/**
 * The NEXORA mark: the slanted N of the mobile app, with the same geometry and
 * colours as its launcher icon (Nexora/tool/make_icon.py). The browser and
 * home-screen icons in src/app (favicon.ico, icon.png, apple-icon.png) are this
 * drawing on a white tile. Decorative: the name next to it, or the link around
 * it, says NEXORA.
 */
export function NexoraMark({ className }: { className?: string }) {
  // Each mark needs its own gradient: one inside a hidden element can't be relied on elsewhere.
  const ribbon = useId();
  return (
    <svg className={className} viewBox="28 34 52 40" aria-hidden focusable="false">
      <defs>
        <linearGradient id={ribbon} gradientUnits="userSpaceOnUse" x1="0" y1="-6" x2="0" y2="114">
          <stop offset="0" stopColor="#00b0ff" />
          <stop offset="1" stopColor="#1e50eb" />
        </linearGradient>
      </defs>
      <path fill="#0b2563" d="M28 74h9.5l8-40H36z" />
      <path fill={`url(#${ribbon})`} d="M36 34h10.5L72 74H61.5z" />
      <path fill="#1558e6" d="M62.5 74H72l8-40h-9.5z" />
    </svg>
  );
}

/** Mark and name side by side; sized by the surrounding font size. `onDark` puts the mark on a white tile. */
export default function NexoraLogo({ onDark = false }: { onDark?: boolean }) {
  return (
    <span className={`nxLogo ${onDark ? "nxLogoOnDark" : ""}`}>
      <span className="nxLogoMark">
        <NexoraMark />
      </span>
      NEXORA
    </span>
  );
}
