/**
 * Season and festival themes for the sign-in screen. Pure: `seasonFor(date)`
 * picks a festival when the day falls in its window, else the time of year.
 * Dates are read from the local date parts of the Date given (the server
 * passes India's date, see `indiaToday()`; the browser its own).
 *
 * Festivals on the Hindu lunar calendar move every year; their days are the
 * tables below (add a year's row when it runs out; a missing year simply
 * falls back to the time of year).
 */

export type SeasonEffect =
  | "snow"
  | "fireworks"
  | "diwali"
  | "holi"
  | "kites"
  | "tricolour"
  | "petals"
  | "rain"
  | "leaves"
  | "motes";

/** A drawn scene on the panel; the rest use the sky and the effect only. */
export type SeasonScene = "christmas" | "none";

export interface Season {
  id: string;
  /** The greeting in one line (for screen readers and the tab). */
  title: string;
  /** The light, spaced line above the headline ("Merry"). */
  kicker: string;
  /** The large gradient headline ("Christmas"). */
  headline: string;
  message: string;
  effect: SeasonEffect;
  scene: SeasonScene;
  /** Night sky: moon and stars. */
  night: boolean;
  /** Panel background, four gradient stops from top-left to bottom-right. */
  sky: [string, string, string, string];
  /** The headline's gradient: deep and light tone. */
  accent: [string, string];
  festival: boolean;
}

type Text = string | ((date: Date) => string);
type SeasonDef = Omit<Season, "title" | "headline"> & { headline: Text };

const comingYear = (d: Date) => String(d.getMonth() === 11 ? d.getFullYear() + 1 : d.getFullYear());

const NIGHT_BLUE: Season["sky"] = ["#0b3552", "#0f4f78", "#0a3a5c", "#082a44"];
const GOLD: Season["accent"] = ["#d9ad57", "#f7e3ad"];

const DEFS: Record<string, SeasonDef> = {
  christmas: {
    id: "christmas",
    kicker: "Merry",
    headline: "Christmas",
    message: "Wishing you a joyful season and a bright, prosperous year ahead for your business.",
    effect: "snow",
    scene: "christmas",
    night: true,
    sky: NIGHT_BLUE,
    accent: GOLD,
    festival: true,
  },
  newyear: {
    id: "newyear",
    kicker: "Happy New Year",
    headline: comingYear,
    message: "Here's to a year of growth, clean books and happy teams.",
    effect: "fireworks",
    scene: "none",
    night: true,
    sky: ["#120c3a", "#24145e", "#1a0f4a", "#0b0726"],
    accent: GOLD,
    festival: true,
  },
  sankranti: {
    id: "sankranti",
    kicker: "Happy Makar",
    headline: "Sankranti",
    message: "May your business soar as high as the kites today.",
    effect: "kites",
    scene: "none",
    night: false,
    sky: ["#0f5e9c", "#1d7fc4", "#2f8fd0", "#145f99"],
    accent: ["#ffb347", "#fff0c2"],
    festival: true,
  },
  republic: {
    id: "republic",
    kicker: "Happy",
    headline: "Republic Day",
    message: "Celebrating the spirit of the Republic. Jai Hind!",
    effect: "tricolour",
    scene: "none",
    night: false,
    sky: ["#0b2350", "#123a7a", "#0e2f66", "#081a3d"],
    accent: ["#ff9933", "#ffe2c2"],
    festival: true,
  },
  holi: {
    id: "holi",
    kicker: "Happy",
    headline: "Holi",
    message: "Wishing you a season full of colour, cheer and new beginnings.",
    effect: "holi",
    scene: "none",
    night: false,
    sky: ["#3a0f5e", "#6a1b7a", "#4a1470", "#26093f"],
    accent: ["#ff5fa2", "#ffe066"],
    festival: true,
  },
  independence: {
    id: "independence",
    kicker: "Happy",
    headline: "Independence Day",
    message: "Proud to help Indian businesses grow freely and fearlessly.",
    effect: "tricolour",
    scene: "none",
    night: false,
    sky: ["#0b2350", "#123a7a", "#0e2f66", "#081a3d"],
    accent: ["#ff9933", "#ffe2c2"],
    festival: true,
  },
  diwali: {
    id: "diwali",
    kicker: "Happy",
    headline: "Diwali",
    message: "May the festival of lights bring prosperity to your home and your business. Shubh Labh!",
    effect: "diwali",
    scene: "none",
    night: false, // new-moon night: no moon
    sky: ["#1a0b3d", "#3b1462", "#2a0e4f", "#12062a"],
    accent: GOLD,
    festival: true,
  },
  winter: {
    id: "winter",
    kicker: "Hello",
    headline: "Winter",
    message: "Stay warm. We'll keep your numbers in order.",
    effect: "snow",
    scene: "none",
    night: true,
    sky: NIGHT_BLUE,
    accent: ["#8fc3ff", "#e6f3ff"],
    festival: false,
  },
  spring: {
    id: "spring",
    kicker: "Hello",
    headline: "Spring",
    message: "A fresh season and a fresh start. Let's make it a good one.",
    effect: "petals",
    scene: "none",
    night: false,
    sky: ["#0c4a4f", "#13706f", "#0f5a5d", "#08393d"],
    accent: ["#ff9ec4", "#ffe6f0"],
    festival: false,
  },
  summer: {
    id: "summer",
    kicker: "Hello",
    headline: "Summer",
    message: "Stay cool. Your workspace is ready when you are.",
    effect: "motes",
    scene: "none",
    night: false,
    sky: ["#5a2a0c", "#8c3d12", "#6e300f", "#3d1a07"],
    accent: ["#ffb347", "#fff0c2"],
    festival: false,
  },
  monsoon: {
    id: "monsoon",
    kicker: "Hello",
    headline: "Monsoon",
    message: "Rain outside, smooth business inside.",
    effect: "rain",
    scene: "none",
    night: false,
    sky: ["#1c2b3a", "#2c4357", "#22364a", "#121e2a"],
    accent: ["#7ec8ff", "#e0f3ff"],
    festival: false,
  },
  autumn: {
    id: "autumn",
    kicker: "Get ready for the",
    headline: "Festive Season",
    message: "Get your stock and teams ready for the busiest months of the year.",
    effect: "leaves",
    scene: "none",
    night: true,
    sky: ["#2a1608", "#4a2810", "#3a1f0c", "#1c0f05"],
    accent: ["#ff9a3c", "#ffe2b8"],
    festival: false,
  },
};

export const SEASON_IDS = Object.keys(DEFS);

/** Lakshmi Puja day, [month, day] by year. */
const DIWALI: Record<number, [number, number]> = {
  2026: [11, 8],
  2027: [10, 29],
  2028: [10, 17],
  2029: [11, 5],
  2030: [10, 26],
};

/** Rangwali Holi (Dhulandi), [month, day] by year. */
const HOLI: Record<number, [number, number]> = {
  2026: [3, 4],
  2027: [3, 22],
  2028: [3, 11],
  2029: [3, 1],
  2030: [3, 20],
};

type Window = [start: number, end: number];

function key(d: Date): number {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/** The days from `before` days ahead of month/day to `after` days past it. */
function around(year: number, month: number, day: number, before: number, after: number): Window {
  return [key(new Date(year, month - 1, day - before)), key(new Date(year, month - 1, day + after))];
}

function fromTable(table: Record<number, [number, number]>, year: number, before: number, after: number): Window | null {
  const md = table[year];
  return md ? around(year, md[0], md[1], before, after) : null;
}

/** Festivals in priority order: the first whose window holds the day wins. */
const FESTIVALS: { id: string; window: (year: number) => Window | null }[] = [
  { id: "diwali", window: (y) => fromTable(DIWALI, y, 3, 2) },
  { id: "holi", window: (y) => fromTable(HOLI, y, 1, 1) },
  { id: "christmas", window: (y) => around(y, 12, 25, 5, 1) },
  { id: "newyear", window: (y) => around(y, 12, 31, 1, 2) },
  { id: "sankranti", window: (y) => around(y, 1, 14, 1, 1) },
  { id: "republic", window: (y) => around(y, 1, 26, 1, 0) },
  { id: "independence", window: (y) => around(y, 8, 15, 1, 0) },
];

function timeOfYear(d: Date): string {
  const m = d.getMonth() + 1;
  if (m === 12 || m === 1 || (m === 2 && d.getDate() < 15)) return "winter";
  if (m <= 3) return "spring";
  if (m <= 6) return "summer";
  if (m <= 9) return "monsoon";
  return "autumn";
}

function build(id: string, date: Date): Season {
  const def = DEFS[id];
  const headline = typeof def.headline === "function" ? def.headline(date) : def.headline;
  return { ...def, headline, title: `${def.kicker} ${headline}` };
}

export function seasonFor(date: Date): Season {
  const k = key(date);
  const y = date.getFullYear();
  for (const f of FESTIVALS) {
    // A window may cross the new year, so look at the years either side too.
    for (const year of [y - 1, y, y + 1]) {
      const w = f.window(year);
      if (w && k >= w[0] && k <= w[1]) return build(f.id, date);
    }
  }
  return build(timeOfYear(date), date);
}

/** A season by id (for previews such as `?season=diwali`), or null. */
export function seasonById(id: string, date: Date = new Date()): Season | null {
  return DEFS[id] ? build(id, date) : null;
}

/** Today's date in India, as a local-midnight Date (servers usually run in UTC). */
export function indiaToday(now: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return new Date(n("year"), n("month") - 1, n("day"));
}
