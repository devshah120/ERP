"use client";

import type { CSSProperties } from "react";
import { SeasonCanvas, useSeason } from "../Seasonal";
import ChristmasScene from "./ChristmasScene";

/**
 * The sign-in screen's left panel: a season / festival sky (moon and stars at
 * night), its drawn scene when it has one (Christmas), its effect (snow,
 * fireworks, kites…), the greeting and three Staffloom highlights. Decorative:
 * the greeting is the only text a screen reader gets.
 */

type V = CSSProperties & Record<`--${string}`, string>;

const HIGHLIGHTS: { value: string; accent?: string; after?: string; label: string }[] = [
  { value: "ERP", accent: "+", after: "HRMS", label: "in one connected workspace" },
  { value: "GST", label: "ready books and invoices" },
  { value: "24", accent: "×", after: "7", label: "access from any device" },
];

export default function FestivePanel({ serverSeasonId }: { serverSeasonId: string }) {
  const season = useSeason(serverSeasonId);
  const style: V = {
    "--sky-1": season.sky[0],
    "--sky-2": season.sky[1],
    "--sky-3": season.sky[2],
    "--sky-4": season.sky[3],
    "--accent-deep": season.accent[0],
    "--accent-light": season.accent[1],
  };

  return (
    <aside className={`lgFest lgFest-${season.id}`} style={style} aria-label={season.title}>
      <div className="lgLayer lgSky" />
      {season.night && (
        <div className="lgMoon" aria-hidden>
          <i />
        </div>
      )}
      <div className="lgLayer lgShade" />

      {season.scene === "christmas" && <ChristmasScene />}

      <div className="lgLayer lgFxLayer" aria-hidden>
        <SeasonCanvas key={season.effect} effect={season.effect} />
      </div>

      <div className="lgContent">
        <div className="lgGreeting">
          <span className="lgKicker">{season.kicker}</span>
          <span className="lgHeadline">{season.headline}</span>
          <p>{season.message}</p>
        </div>
        <div className="lgStats" aria-hidden>
          {HIGHLIGHTS.map((h) => (
            <div key={h.label} className="lgStat">
              <b>
                {h.value}
                {h.accent && <i>{h.accent}</i>}
                {h.after}
              </b>
              <span>{h.label}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
