/**
 * Header themes: a seasonal look for the top bar (background, decorations and
 * a light particle effect). Purely cosmetic and personal, so the choice lives in
 * the browser per user (see `useHeaderTheme`), never on the server.
 */

export type ParticleKind = "snow" | "petal" | "leaf" | "rain" | "spark" | "mote";

export type HeaderThemeId =
  | "classic"
  | "winter"
  | "festive"
  | "aurora"
  | "spring"
  | "summer"
  | "monsoon"
  | "autumn"
  | "diwali";

export type HeaderThemeChoice = HeaderThemeId | "auto";

export interface HeaderTheme {
  id: HeaderThemeId;
  name: string;
  description: string;
  /** Particles drawn on the header's canvas; none = decorations only. */
  particles?: { kind: ParticleKind; density: number; colors: string[] };
}

export const HEADER_THEMES: HeaderTheme[] = [
  { id: "classic", name: "Classic", description: "The plain Staffloom header" },
  {
    id: "winter",
    name: "Winter",
    description: "Falling snow and frosted drifts",
    particles: { kind: "snow", density: 3.2, colors: ["#ffffff"] },
  },
  {
    id: "festive",
    name: "Festive lights",
    description: "Twinkling bulbs for Christmas & New Year",
    particles: { kind: "snow", density: 1.2, colors: ["#ffffff"] },
  },
  { id: "aurora", name: "Aurora", description: "Slow, glowing northern lights" },
  {
    id: "spring",
    name: "Spring blossom",
    description: "Cherry petals on the breeze",
    particles: { kind: "petal", density: 1.4, colors: ["#f9a8d4", "#fbcfe8", "#f472b6", "#fecdd3"] },
  },
  {
    id: "summer",
    name: "Summer sun",
    description: "Warm sunshine and floating light",
    particles: { kind: "mote", density: 1.2, colors: ["#fbbf24", "#fde68a", "#fb923c"] },
  },
  {
    id: "monsoon",
    name: "Monsoon",
    description: "Soft clouds and gentle rain",
    particles: { kind: "rain", density: 3, colors: ["rgba(71, 105, 150, 0.45)"] },
  },
  {
    id: "autumn",
    name: "Autumn",
    description: "Drifting leaves in warm colours",
    particles: { kind: "leaf", density: 0.9, colors: ["#ea580c", "#f59e0b", "#b45309", "#dc2626"] },
  },
  {
    id: "diwali",
    name: "Festival of lights",
    description: "Marigold garland and golden sparkles",
    particles: { kind: "spark", density: 1.6, colors: ["#f59e0b", "#fbbf24", "#fb923c"] },
  },
];

export const HEADER_THEME_BY_ID = new Map(HEADER_THEMES.map((t) => [t.id, t]));

/** The theme "Auto" shows on a date: winter Dec–Feb, spring Mar–Apr, summer May–Jun, monsoon Jul–Sep, Diwali Oct–Nov. */
export function seasonalTheme(date: Date): HeaderThemeId {
  const month = date.getMonth();
  if (month === 11 || month <= 1) return "winter";
  if (month <= 3) return "spring";
  if (month <= 5) return "summer";
  if (month <= 8) return "monsoon";
  return "diwali";
}

export function resolveHeaderTheme(choice: HeaderThemeChoice, date: Date = new Date()): HeaderThemeId {
  return choice === "auto" ? seasonalTheme(date) : choice;
}

export type EffectIntensity = "subtle" | "balanced" | "lively";

export const INTENSITY_FACTOR: Record<EffectIntensity, number> = { subtle: 0.5, balanced: 1, lively: 1.7 };

export interface HeaderThemePrefs {
  theme: HeaderThemeChoice;
  intensity: EffectIntensity;
  /** false draws the effect once, without movement. */
  motion: boolean;
}

export const DEFAULT_HEADER_PREFS: HeaderThemePrefs = { theme: "auto", intensity: "balanced", motion: true };

/** Reads stored prefs, falling back field by field on anything unknown. */
export function parseHeaderPrefs(raw: string | null): HeaderThemePrefs {
  if (!raw) return DEFAULT_HEADER_PREFS;
  try {
    const value = JSON.parse(raw) as Partial<HeaderThemePrefs>;
    const theme =
      value.theme === "auto" || HEADER_THEME_BY_ID.has(value.theme as HeaderThemeId)
        ? (value.theme as HeaderThemeChoice)
        : DEFAULT_HEADER_PREFS.theme;
    const intensity =
      value.intensity && value.intensity in INTENSITY_FACTOR ? value.intensity : DEFAULT_HEADER_PREFS.intensity;
    const motion = typeof value.motion === "boolean" ? value.motion : DEFAULT_HEADER_PREFS.motion;
    return { theme, intensity, motion };
  } catch {
    return DEFAULT_HEADER_PREFS;
  }
}
