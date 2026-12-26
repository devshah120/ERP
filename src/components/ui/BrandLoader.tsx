"use client";

import { useEffect } from "react";
import { StaffloomMark } from "@/components/ui/StaffloomLogo";
import { holdScreenLoader } from "@/lib/api/activity";

/** The Staffloom mark on a white tile inside a spinning ring, with a label under it. */
export function BrandLoaderBadge({ label }: { label?: string }) {
  return (
    <div className="brandLoader">
      <span className="brandLoaderBadge">
        <span className="brandLoaderRing" />
        <span className="brandLoaderTile">
          <StaffloomMark className="brandLoaderMark" />
        </span>
      </span>
      {label ? <span className="brandLoaderLabel">{label}</span> : null}
    </div>
  );
}

/**
 * The loader in the centre of the screen, on its own (screens outside the app shell, where
 * TopLoader is not mounted).
 */
export default function BrandLoader({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="brandOverlay brandOverlayOn brandOverlayStatic" role="status" aria-live="polite">
      <BrandLoaderBadge label={label} />
    </div>
  );
}

/**
 * Inside the app shell: asks TopLoader's single centred loader to show `label` while this is
 * mounted, so a screen loading and its requests never stack two loaders.
 */
export function HoldBrandLoader({ label = "Loading…" }: { label?: string }) {
  useEffect(() => holdScreenLoader(label), [label]);
  return <div className="brandLoaderSpace" aria-hidden="true" />;
}
