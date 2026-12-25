/**
 * Season and festival themes for the sign-in screen. Pure: `seasonFor(date)`
 * picks a festival when the day falls in its window, else the time of year.
 * Dates are read in the visitor's own calendar (local date parts).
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

export interface Season {
  id: string;
  title: string;
  message: string;
  effect: SeasonEffect;
  /** Two colours for the greeting's gradient title. */
  accent: [string, string];
  festival: boolean;
}

type SeasonDef = Omit<Season, "title"> & { title: string | ((date: Date) => string) };

const DEFS: Record<string, SeasonDef> = {
  christmas: {
    id: "christmas",
    title: "Merry Christmas",
    message: "Warm wishes from all of us at NEXORA. May the season bring joy, warmth and a full order book.",
    effect: "snow",
    accent: ["#ff8a8a", "#ffd88a"],
    festival: true,
  },
  newyear: {
    id: "newyear",
    title: (d) => `Happy New Year ${d.getMonth() === 11 ? d.getFullYear() + 1 : d.getFullYear()}`,
    message: "Here's to a year of growth, clean books and happy teams.",
    effect: "fireworks",
    accent: ["#ffd36e", "#ff7ad9"],
    festival: true,
  },
  sankranti: {
    id: "sankranti",
    title: "Happy Makar Sankranti",
    message: "May your business soar as high as the kites today.",
    effect: "kites",
    accent: ["#ffb347", "#ff6f91"],
    festival: true,
  },
  republic: {
    id: "republic",
    title: "Happy Republic Day",
    message: "Celebrating the spirit of the Republic. Jai Hind!",
    effect: "tricolour",
    accent: ["#ff9933", "#4ade80"],
    festival: true,
  },
  holi: {
    id: "holi",
    title: "Happy Holi",
    message: "Wishing you a season full of colour, cheer and new beginnings.",
    effect: "holi",
    accent: ["#ff5fa2", "#ffd400"],
    festival: true,
  },
  independence: {
    id: "independence",
    title: "Happy Independence Day",
    message: "Proud to help Indian businesses grow freely and fearlessly.",
    effect: "tricolour",
    accent: ["#ff9933", "#4ade80"],
    festival: true,
  },
  diwali: {
    id: "diwali",
    title: "Happy Diwali",
    message: "May the festival of lights bring prosperity to your home and your business. Shubh Labh!",
    effect: "diwali",
    accent: ["#ffd36e", "#ff8c42"],
    festival: true,
  },
  winter: {
    id: "winter",
    title: "Hello, winter",
    message: "Stay warm. We'll keep your numbers in order.",
    effect: "snow",
    accent: ["#bfe3ff", "#8fb6ff"],
    festival: false,
  },
  spring: {
    id: "spring",
    title: "Spring is here",
    message: "A fresh season and a fresh start. Let's make it a good one.",
    effect: "petals",
    accent: ["#ffb3d1", "#ffe08a"],
    festival: false,
  },
  summer: {
    id: "summer",
    title: "Sunny days",
    message: "Stay cool. Your workspace is ready when you are.",
    effect: "motes",
    accent: ["#ffd36e", "#ff9f5a"],
    festival: false,
  },
  monsoon: {
    id: "monsoon",
    title: "Monsoon is here",
    message: "Rain outside, smooth business inside.",
    effect: "rain",
    accent: ["#9fd8ff", "#7ee0c3"],
    festival: false,
  },
  autumn: {
    id: "autumn",
    title: "Festive season ahead",
    message: "Get your stock and teams ready for the busiest months of the year.",
    effect: "leaves",
    accent: ["#ffb35c", "#ff7a59"],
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
  return { ...def, title: typeof def.title === "function" ? def.title(date) : def.title };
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
