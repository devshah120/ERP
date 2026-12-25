import type { CSSProperties, ReactElement } from "react";

/**
 * The Christmas night scene on the sign-in panel: fairy lights and hanging
 * baubles along the top, Santa's sleigh crossing the sky, a snowy village
 * with a chapel along the bottom and a lit tree in the corner. Plain SVG;
 * motion is CSS (classes `xm*` in globals.css, opacity / transform only).
 * Positions come from a seeded generator so the server and the browser draw
 * exactly the same scene.
 */

type V = CSSProperties & Record<`--${string}`, string>;
type Pt = [number, number];

const r1 = (n: number) => Math.round(n * 10) / 10;

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}

function quad(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
}

const WARM = ["#fff4d6", "#ffd36b", "#ffe9b3", "#ffbf57"];
/** Only for the tables built when the module loads, never during render. */
const rand = seeded(2026);

/** A stable 0..1 from a position, for timings chosen during render. */
function hash(x: number, y: number): number {
  let h = Math.imul(Math.round(x * 10), 73856093) ^ Math.imul(Math.round(y * 10), 19349663);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) % 1000) / 1000;
}

/* ------------------------------------------------------------------ */
/* Gradients (ids are global to the page, so prefixed `xm`)           */
/* ------------------------------------------------------------------ */

function ChristmasDefs() {
  const ball = (id: string, light: string, mid: string, dark: string) => (
    <radialGradient id={id} cx=".33" cy=".3" r=".85">
      <stop offset="0" stopColor={light} />
      <stop offset=".5" stopColor={mid} />
      <stop offset="1" stopColor={dark} />
    </radialGradient>
  );
  const down = (id: string, top: string, bottom: string) => (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stopColor={top} />
      <stop offset="1" stopColor={bottom} />
    </linearGradient>
  );
  const glow = (id: string, color: string, opacity: number) => (
    <radialGradient id={id}>
      <stop offset="0" stopColor={color} stopOpacity={opacity} />
      <stop offset="1" stopColor={color} stopOpacity="0" />
    </radialGradient>
  );
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden focusable="false">
      <defs>
        {ball("xmRed", "#ffa3a8", "#d42a3c", "#6a0d1b")}
        {ball("xmGold", "#fff5c8", "#e6b552", "#875816")}
        {ball("xmBlue", "#bde4ff", "#3189d2", "#0f3870")}
        {ball("xmSilver", "#ffffff", "#c9d6e6", "#6f819a")}
        <linearGradient id="xmStar" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff6c9" />
          <stop offset=".5" stopColor="#eec463" />
          <stop offset="1" stopColor="#a5781f" />
        </linearGradient>
        {down("xmFir", "#1b8463", "#07302c")}
        {down("xmSnow", "#ffffff", "#d5e6f8")}
        {down("xmWin", "#fff3b8", "#ffae45")}
        {down("xmRoof", "#1a6597", "#0a3858")}
        <linearGradient id="xmShade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".36" />
        </linearGradient>
        {down("xmHillFar", "#0e6c9c", "#0a4b76")}
        {down("xmHillMid", "#3a9fd8", "#0f4e77")}
        {down("xmGround", "#f0f8fe", "#8fd3f2")}
        {down("xmSleigh", "#e2404d", "#80101e")}
        {down("xmCoat", "#de3747", "#8a1324")}
        {down("xmSack", "#c88a4c", "#6b3e1f")}
        {down("xmDeer", "#ab7a52", "#5f3c27")}
        <linearGradient id="xmTrunk" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6d452a" />
          <stop offset="1" stopColor="#2a190f" />
        </linearGradient>
        {glow("xmHalo", "#ffc566", 0.75)}
        {glow("xmPool", "#ffc566", 0.36)}
        {glow("xmTreeGlow", "#ffcf7a", 0.3)}
        {glow("xmStarHalo", "#fff0b0", 0.85)}
        <radialGradient id="xmPuff">
          <stop offset="0" stopColor="#f5fbff" stopOpacity=".95" />
          <stop offset=".55" stopColor="#d8edfb" stopOpacity=".5" />
          <stop offset="1" stopColor="#d8edfb" stopOpacity="0" />
        </radialGradient>
      </defs>
    </svg>
  );
}

/** A fairy light: soft halo, bulb and glint; only its opacity animates. */
function Bulb({ x, y, color, r = 2.6 }: { x: number; y: number; color: string; r?: number }) {
  const h = hash(x, y);
  const style: V = { "--d": `${r1(1.7 + h * 2.5)}s`, "--w": `${r1(-hash(y, x) * 4)}s` };
  return (
    <g className="xmBulb" style={style}>
      <circle cx={r1(x)} cy={r1(y)} r={r1(r * 2.7)} fill={color} opacity=".26" />
      <circle cx={r1(x)} cy={r1(y)} r={r} fill={color} />
      <circle cx={r1(x - r * 0.3)} cy={r1(y - r * 0.32)} r={r1(r * 0.34)} fill="#fff" opacity=".85" />
    </g>
  );
}

/* ------------------------------------------------------------------ */
/* Sky: stars, sparkles, rising embers                                */
/* ------------------------------------------------------------------ */

const STARS = Array.from({ length: 50 }, () => ({
  left: r1(rand() * 100),
  top: r1(rand() * 54),
  s: r1(1 + rand() * 1.8),
  d: r1(2.4 + rand() * 4),
  w: r1(-rand() * 6),
}));
const SPARKLES = Array.from({ length: 15 }, (_, i) => ({
  left: r1(3 + rand() * 92),
  top: r1(i < 8 ? rand() * 46 : 42 + rand() * 46),
  s: 7 + Math.floor(rand() * 6),
  d: r1(3.2 + rand() * 3),
  w: r1(-rand() * 6),
  color: i < 8 && i % 2 ? "#d2e8ff" : "#f4e0ae",
}));
const EMBERS = Array.from({ length: 20 }, (_, i) => ({
  left: r1(5 + rand() * 90),
  top: r1(46 + rand() * 48),
  s: 2 + (i % 3),
  w: r1(-rand() * 16),
  d: r1(12 + rand() * 10),
  dx: r1((i % 2 ? 1 : -1) * (8 + rand() * 26)),
  color: i % 3 ? "#f3d58a" : "#ffdba6",
}));

function Sky() {
  return (
    <div className="lgLayer xmStars" aria-hidden>
      {STARS.map((s, i) => (
        <i key={i} className="xmDot" style={{ left: `${s.left}%`, top: `${s.top}%`, width: s.s, height: s.s, "--d": `${s.d}s`, "--w": `${s.w}s` } as V} />
      ))}
      {SPARKLES.map((g, i) => (
        <i
          key={`s${i}`}
          className="xmSparkle"
          style={{ left: `${g.left}%`, top: `${g.top}%`, width: g.s, height: g.s, background: g.color, "--d": `${g.d}s`, "--w": `${g.w}s` } as V}
        />
      ))}
      {EMBERS.map((p, i) => (
        <i
          key={`e${i}`}
          className="xmEmber"
          style={{ left: `${p.left}%`, top: `${p.top}%`, width: p.s, height: p.s, background: p.color, "--d": `${p.d}s`, "--w": `${p.w}s`, "--dx": `${p.dx}px` } as V}
        />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Fairy lights along the top, and baubles hanging from them          */
/* ------------------------------------------------------------------ */

const SWAGS = [
  [-10, 190, 46],
  [190, 390, 38],
  [390, 590, 46],
  [590, 790, 38],
].map(([x0, x1, depth], k) => {
  const a: Pt = [x0, 0];
  const b: Pt = [x1, 0];
  const c: Pt = [(x0 + x1) / 2, depth];
  return {
    d: `M${x0} 0 Q${c[0]} ${c[1]} ${x1} 0`,
    bulbs: Array.from({ length: 7 }, (_, i) => {
      const [x, y] = quad(a, c, b, (i + 1) / 8);
      return { x, y, color: WARM[(i + k * 2) % 4] };
    }),
  };
});

function FairyLights() {
  return (
    <svg className="xmLights" viewBox="0 0 760 64" preserveAspectRatio="xMidYMin slice" aria-hidden focusable="false">
      {SWAGS.map((g, k) => (
        <g key={k}>
          <path d={g.d} stroke="#5fb8e6" strokeOpacity=".65" strokeWidth="1.3" fill="none" />
          {g.bulbs.map((b, i) => (
            <g key={i}>
              <rect x={r1(b.x - 1.4)} y={r1(b.y + 1)} width="2.8" height="4" rx=".8" fill="#2f6f93" />
              <Bulb x={b.x} y={b.y + 9} color={b.color} r={3.1} />
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}

/** A glass bauble at (cx, cy): body, two frosted bands, a highlight. */
function Bauble({ cx, cy, r, fill }: { cx: number; cy: number; r: number; fill: string }) {
  const band = (dy: number) => (
    <path
      d={`M${r1(cx - Math.sqrt(r * r - dy * dy))} ${r1(cy + dy)} Q${cx} ${r1(cy + dy + r * 0.22)} ${r1(cx + Math.sqrt(r * r - dy * dy))} ${r1(cy + dy)}`}
      stroke="#fff1c9"
      strokeWidth="1.1"
      strokeDasharray="1.6 1.8"
      fill="none"
      opacity=".75"
    />
  );
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill={`url(#${fill})`} />
      {band(-r * 0.25)}
      {band(r * 0.3)}
      <path
        d={`M${r1(cx - r * 0.55)} ${r1(cy - r * 0.1)} Q${r1(cx - r * 0.55)} ${r1(cy - r * 0.62)} ${r1(cx - r * 0.08)} ${r1(cy - r * 0.68)}`}
        stroke="#fff"
        strokeWidth={r1(r * 0.16)}
        strokeLinecap="round"
        fill="none"
        opacity=".55"
      />
    </>
  );
}

const HANGING: [left: number, length: number, radius: number, fill: string][] = [
  [3, 52, 9, "xmRed"],
  [9.5, 28, 7, "xmSilver"],
  [16, 66, 8, "xmGold"],
  [92.5, 46, 8.5, "xmBlue"],
];

function HangingBaubles() {
  return (
    <div className="lgLayer xmHangs" aria-hidden>
      {HANGING.map(([left, len, r, fill], i) => {
        const w = r * 2 + 6;
        const cx = r + 3;
        const h = len + r * 2 + 9;
        return (
          <div key={i} className="xmHang" style={{ left: `${left}%`, "--d": `${r1(3.2 + i * 0.8)}s`, "--w": `${r1(-i * 1.1)}s` } as V}>
            <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
              <path d={`M${cx} 0 V${len}`} stroke="#e8c36a" strokeWidth="1" />
              <path d={`M${cx - 3} ${len + 5} V${len + 1} Q${cx} ${len - 2} ${cx + 3} ${len + 1} V${len + 5}Z`} fill="#d9a548" />
              <Bauble cx={cx} cy={len + 5 + r} r={r} fill={fill} />
            </svg>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Village                                                            */
/* ------------------------------------------------------------------ */

/** A two-tier fir with snow on each tier's edge. */
function Fir({ x, y, h, opacity = 1 }: { x: number; y: number; h: number; opacity?: number }) {
  const w = h * 0.62;
  const tier = (top: number, bottom: number, half: number, k: number) => (
    <g key={k}>
      <path d={`M${r1(x)} ${r1(top)} L${r1(x + half)} ${r1(bottom)} L${r1(x - half)} ${r1(bottom)}Z`} fill="#0a3a3c" />
      <path
        d={`M${r1(x - half)} ${r1(bottom)} Q${r1(x - half / 2)} ${r1(bottom - 4)} ${r1(x)} ${r1(bottom - 2)} Q${r1(x + half / 2)} ${r1(bottom - 4)} ${r1(x + half)} ${r1(bottom)} Q${r1(x)} ${r1(bottom + 2)} ${r1(x - half)} ${r1(bottom)}Z`}
        fill="#eef6ff"
      />
      <path d={`M${r1(x)} ${r1(top)} L${r1(x + half * 0.28)} ${r1(top + (bottom - top) * 0.3)} L${r1(x - half * 0.28)} ${r1(top + (bottom - top) * 0.3)}Z`} fill="#eef6ff" opacity=".9" />
    </g>
  );
  return (
    <g opacity={opacity}>
      <rect x={r1(x - 1.5)} y={r1(y - h * 0.12)} width="3" height={r1(h * 0.12)} fill="#3a2920" />
      {tier(y - h, y - h * 0.38, w * 0.34, 0)}
      {tier(y - h * 0.62, y - h * 0.1, w * 0.5, 1)}
    </g>
  );
}

/** An arched window with a warm glow and a flicker. */
function ArchWindow({ x, y, w, h, delay }: { x: number; y: number; w: number; h: number; delay: number }) {
  const r = w / 2;
  const d = `M${r1(x)} ${r1(y + h)} V${r1(y + r)} A${r1(r)} ${r1(r)} 0 0 1 ${r1(x + w)} ${r1(y + r)} V${r1(y + h)}Z`;
  return (
    <>
      <circle className="xmGlow" cx={r1(x + r)} cy={r1(y + h / 2)} r={r1(Math.max(w, h) * 1.5)} fill="url(#xmHalo)" style={{ "--w": `${delay}s` } as V} />
      <g className="xmFlicker" style={{ "--w": `${delay}s`, "--d": `${r1(5 + hash(x, y) * 3)}s` } as V}>
        <path d={d} fill="url(#xmWin)" />
        <path d={`M${r1(x + r)} ${r1(y + 1)}V${r1(y + h)}M${r1(x)} ${r1(y + h * 0.58)}H${r1(x + w)}`} stroke="#5d3519" strokeWidth=".9" opacity=".75" />
      </g>
      <rect x={r1(x - 1.5)} y={r1(y + h)} width={r1(w + 3)} height="2.4" rx="1.2" fill="#eaf4ff" />
    </>
  );
}

/** Icicles hanging under an eave from x0 to x1. */
function Icicles({ x0, x1, y }: { x0: number; x1: number; y: number }) {
  const n = Math.max(3, Math.round((x1 - x0) / 9));
  const step = (x1 - x0) / n;
  let d = "";
  for (let i = 0; i < n; i++) {
    const x = x0 + step * (i + 0.5);
    const len = 3 + ((i * 7) % 5);
    d += `M${r1(x - 1.4)} ${y} L${r1(x)} ${r1(y + len)} L${r1(x + 1.4)} ${y}Z`;
  }
  return <path d={d} fill="#e6f2ff" opacity=".9" />;
}

function Cottage({
  x,
  ground,
  w,
  h,
  wall,
  roof,
  smoke,
  lights,
  delay = 0,
}: {
  x: number;
  ground: number;
  w: number;
  h: number;
  wall: string;
  roof: number;
  smoke?: boolean;
  lights?: boolean;
  delay?: number;
}) {
  const top = ground - h;
  const cx = x + w / 2;
  const eaveL = x - 6;
  const eaveR = x + w + 6;
  const apex = top - roof;
  const chimneyX = x + w * 0.22;
  const chimneyTop = top - roof * 0.62;
  // A blanket of snow on both roof slopes, thicker at the ridge.
  const snow = `M${eaveL} ${top + 1} L${r1(cx)} ${r1(apex - 3)} L${eaveR} ${top + 1} L${eaveR - 2} ${top + 5} Q${r1(cx + w * 0.25)} ${r1(top - roof * 0.35)} ${r1(cx)} ${r1(apex + 6)} Q${r1(cx - w * 0.25)} ${r1(top - roof * 0.35)} ${eaveL + 2} ${top + 5}Z`;
  const wide = w >= 80;
  const doorX = wide ? cx - 6 : x + w * 0.6;
  const roofLights = lights
    ? Array.from({ length: 5 }, (_, k) => {
        const t = (k + 1) / 6;
        const yy = top + 4 + (apex - top) * t;
        return [
          <Bulb key={`l${k}`} x={eaveL + (cx - eaveL) * t} y={yy + 3} color={WARM[k % 4]} r={2} />,
          <Bulb key={`r${k}`} x={eaveR - (eaveR - cx) * t} y={yy + 3} color={WARM[(k + 2) % 4]} r={2} />,
        ];
      })
    : null;
  return (
    <g>
      <ellipse className="xmPool" cx={r1(cx)} cy={ground + 2} rx={r1(w * 0.85)} ry="7" fill="url(#xmPool)" />
      <rect x={r1(chimneyX)} y={r1(chimneyTop)} width="10" height={r1(top - chimneyTop + 2)} fill="#0a2a43" />
      <rect x={r1(chimneyX - 1.5)} y={r1(chimneyTop - 3)} width="13" height="4.5" rx="2" fill="#f4f8ff" />
      {smoke && (
        <g className="xmSmoke">
          {[0, -1.7, -3.4].map((d) => (
            <circle key={d} cx={r1(chimneyX + 5)} cy={r1(chimneyTop - 8)} r="3.3" style={{ "--w": `${d}s` } as V} />
          ))}
        </g>
      )}
      <rect x={x} y={top} width={w} height={h} fill={wall} />
      <rect x={x} y={top} width={w} height={h} fill="url(#xmShade)" />
      <path d={`M${eaveL} ${top + 2} L${r1(cx)} ${r1(apex)} L${eaveR} ${top + 2}Z`} fill="url(#xmRoof)" />
      <path d={snow} fill="url(#xmSnow)" />
      <Icicles x0={x - 2} x1={x + w + 2} y={top + 4} />
      {roof >= 26 && (
        <>
          <circle className="xmGlow" cx={r1(cx)} cy={r1(top - roof * 0.32)} r="8" fill="url(#xmHalo)" style={{ "--w": "-2s" } as V} />
          <circle cx={r1(cx)} cy={r1(top - roof * 0.32)} r="3.3" fill="url(#xmWin)" />
        </>
      )}
      {wide ? (
        <>
          <ArchWindow x={x + w * 0.12} y={top + h * 0.26} w={12} h={16} delay={delay} />
          <ArchWindow x={x + w * 0.76} y={top + h * 0.26} w={12} h={16} delay={delay - 1.5} />
        </>
      ) : (
        <ArchWindow x={x + w * 0.15} y={top + h * 0.3} w={11} h={15} delay={delay} />
      )}
      <path d={`M${r1(doorX)} ${ground} V${ground - 13} A6 6 0 0 1 ${r1(doorX + 12)} ${ground - 13} V${ground}Z`} fill="#6d1e2d" />
      <circle cx={r1(doorX + 9)} cy={ground - 8} r=".9" fill="#f3d58a" />
      <circle cx={r1(doorX + 6)} cy={ground - 14} r="3.8" fill="none" stroke="#227d57" strokeWidth="2.2" />
      <path d={`M${r1(doorX + 4.6)} ${ground - 10.6} l1.4 2 l1.4 -2`} stroke="#e0344a" strokeWidth="1.3" fill="none" />
      {roofLights}
    </g>
  );
}

/** A small chapel with a spire and a lit round window. */
function Chapel({ x, ground }: { x: number; ground: number }) {
  const w = 46;
  const h = 46;
  const top = ground - h;
  const towerX = x + w / 2 - 9;
  const towerTop = top - 30;
  return (
    <g>
      <ellipse className="xmPool" cx={x + w / 2} cy={ground + 2} rx="40" ry="7" fill="url(#xmPool)" />
      <rect x={towerX} y={towerTop} width="18" height={ground - towerTop} fill="#0b3c5e" />
      <rect x={towerX} y={towerTop} width="18" height={ground - towerTop} fill="url(#xmShade)" />
      <path d={`M${towerX - 2} ${towerTop} L${towerX + 9} ${towerTop - 30} L${towerX + 20} ${towerTop}Z`} fill="url(#xmRoof)" />
      <path d={`M${towerX - 2} ${towerTop} L${towerX + 9} ${towerTop - 30} L${towerX + 20} ${towerTop} L${towerX + 15} ${towerTop + 2} L${towerX + 9} ${towerTop - 18} L${towerX + 3} ${towerTop + 2}Z`} fill="url(#xmSnow)" />
      <path d={`M${towerX + 9} ${towerTop - 30} V${towerTop - 40} M${towerX + 5.5} ${towerTop - 36} H${towerX + 12.5}`} stroke="#f0c869" strokeWidth="1.6" strokeLinecap="round" />
      <path d={`M${towerX + 5} ${towerTop + 18} V${towerTop + 11} A4 4 0 0 1 ${towerX + 13} ${towerTop + 11} V${towerTop + 18}Z`} fill="#0a2a43" />
      <circle cx={towerX + 9} cy={towerTop + 15} r="2" fill="#f0c869" />
      <rect x={x} y={top} width={w} height={h} fill="#0a4569" />
      <rect x={x} y={top} width={w} height={h} fill="url(#xmShade)" />
      <rect x={x - 3} y={top - 1} width={w + 6} height="4" rx="2" fill="#eaf4ff" />
      <circle className="xmGlow" cx={x + w / 2} cy={top + 14} r="16" fill="url(#xmHalo)" style={{ "--w": "-3s" } as V} />
      <circle cx={x + w / 2} cy={top + 14} r="6" fill="url(#xmWin)" />
      <path d={`M${x + w / 2} ${top + 8}V${top + 20}M${x + w / 2 - 6} ${top + 14}H${x + w / 2 + 6}`} stroke="#5d3519" strokeWidth=".8" opacity=".7" />
      <path d={`M${x + w / 2 - 7} ${ground} V${ground - 14} A7 7 0 0 1 ${x + w / 2 + 7} ${ground - 14} V${ground}Z`} fill="#6d1e2d" />
      <ArchWindow x={x + 5} y={top + 20} w={8} h={12} delay={-2.5} />
      <ArchWindow x={x + w - 13} y={top + 20} w={8} h={12} delay={-0.8} />
    </g>
  );
}

function StreetLamp({ x, ground }: { x: number; ground: number }) {
  return (
    <g>
      <circle className="xmGlow" cx={x} cy={ground - 38} r="28" fill="url(#xmHalo)" style={{ "--w": "-1s" } as V} />
      <rect x={x - 1.1} y={ground - 32} width="2.2" height="32" fill="#0a2a43" />
      <path d={`M${x - 4} ${ground - 32} H${x + 4} L${x + 5} ${ground - 44} H${x - 5}Z`} fill="#ffe6a0" />
      <path d={`M${x - 6.5} ${ground - 44} L${x} ${ground - 50} L${x + 6.5} ${ground - 44}Z`} fill="#0a2a43" />
      <path d={`M${x - 7} ${ground - 44.5} L${x} ${ground - 51} L${x + 7} ${ground - 44.5}`} stroke="#f2f8ff" strokeWidth="1.6" fill="none" strokeLinejoin="round" />
    </g>
  );
}

function Village() {
  return (
    <svg className="xmVillage" viewBox="0 0 900 170" preserveAspectRatio="xMinYMax slice" aria-hidden focusable="false">
      <path d="M0 98 Q90 76 200 92 Q330 110 450 86 Q580 64 700 90 Q810 110 900 84 V170H0Z" fill="url(#xmHillFar)" />
      <path d="M0 98 Q90 76 200 92 Q330 110 450 86 Q580 64 700 90 Q810 110 900 84" fill="none" stroke="#d2e6ff" strokeOpacity=".22" strokeWidth="1.5" />
      {[22, 64, 128, 196, 262, 344, 416, 508, 588, 662, 746, 830].map((x, i) => (
        <Fir key={x} x={x} y={124 + ((i * 5) % 7)} h={24 + ((i * 7) % 4) * 5} opacity={0.5} />
      ))}
      <path d="M0 124 Q120 108 240 120 Q380 134 520 114 Q680 96 900 116 V170H0Z" fill="url(#xmHillMid)" />
      <path d="M0 124 Q120 108 240 120 Q380 134 520 114 Q680 96 900 116" fill="none" stroke="#eaf4ff" strokeOpacity=".3" strokeWidth="1.5" />
      {[556, 610, 668, 728, 790].map((x, i) => (
        <Fir key={x} x={x} y={140 + (i % 2) * 3} h={38 + (i % 3) * 7} opacity={0.88} />
      ))}
      <Cottage x={18} ground={148} w={70} h={46} wall="#0b3552" roof={28} smoke />
      <Chapel x={104} ground={149} />
      <Cottage x={170} ground={149} w={92} h={58} wall="#0a4468" roof={34} lights delay={-2} />
      <Cottage x={278} ground={148} w={62} h={42} wall="#0c3d5f" roof={24} delay={-3.4} />
      <StreetLamp x={356} ground={150} />
      <Cottage x={372} ground={149} w={86} h={54} wall="#0a4d78" roof={32} smoke lights delay={-1} />
      <Fir x={480} y={150} h={56} />
      <Fir x={502} y={152} h={40} />
      <path d="M0 150 Q80 144 170 149 Q280 154 380 147 Q520 142 660 149 Q790 153 900 145 V170H0Z" fill="url(#xmGround)" />
      <path d="M0 160 Q140 154 280 159 Q460 163 620 156 Q780 151 900 157 V170H0Z" fill="#f3f9ff" opacity=".85" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Tree                                                               */
/* ------------------------------------------------------------------ */

/** Five straight-sided tiers with a rounded, scalloped hem. */
const TIERS: [top: number, base: number, half: number][] = [
  [42, 128, 34],
  [86, 196, 52],
  [142, 266, 68],
  [204, 340, 84],
  [268, 418, 98],
];

function tierOutline(cx: number, top: number, base: number, half: number): string {
  const n = Math.max(4, Math.round(half / 11));
  const step = (2 * half) / n;
  let d = `M${cx} ${top} L${cx - half} ${base}`;
  for (let i = 0; i < n; i++) {
    const x0 = cx - half + step * i;
    d += ` A${r1(step / 2)} ${r1(step / 2.6)} 0 0 0 ${r1(x0 + step)} ${base}`;
  }
  return `${d} Z`;
}

function starPath(cx: number, cy: number, outer: number, inner: number): string {
  let d = "";
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const q = i % 2 ? inner : outer;
    d += `${i ? "L" : "M"}${r1(cx + Math.cos(a) * q)} ${r1(cy + Math.sin(a) * q)}`;
  }
  return `${d}Z`;
}

/** A wrapped present with a ribbon and a bow. */
function Present({ x, y, w, h, color, ribbon }: { x: number; y: number; w: number; h: number; color: string; ribbon: string }) {
  const cx = x + w / 2;
  return (
    <g>
      <rect x={x} y={y + 4} width={w} height={h - 4} rx="1.5" fill={color} />
      <rect x={x} y={y + 4} width={w} height={h - 4} rx="1.5" fill="url(#xmShade)" />
      <rect x={x - 2} y={y} width={w + 4} height="6" rx="1.5" fill={color} />
      <rect x={r1(cx - 2)} y={y} width="4" height={h} fill={ribbon} />
      <ellipse cx={r1(cx - 4.5)} cy={y - 2} rx="5" ry="3" fill="none" stroke={ribbon} strokeWidth="2.2" transform={`rotate(-20 ${r1(cx - 4.5)} ${y - 2})`} />
      <ellipse cx={r1(cx + 4.5)} cy={y - 2} rx="5" ry="3" fill="none" stroke={ribbon} strokeWidth="2.2" transform={`rotate(20 ${r1(cx + 4.5)} ${y - 2})`} />
      <circle cx={cx} cy={y} r="2" fill={ribbon} />
    </g>
  );
}

const BALL_FILLS = ["xmRed", "xmGold", "xmBlue", "xmSilver"];

/** Ornaments: a few per tier, spread across its width. */
const ORNAMENTS = TIERS.flatMap(([top, base, half], k) => {
  const count = k + 1;
  return Array.from({ length: count }, (_, i) => {
    const y = top + (base - top) * (0.62 + rand() * 0.22);
    const spread = half * ((y - top) / (base - top)) * 0.78;
    const x = count === 1 ? 100 : 100 - spread + ((2 * spread) / (count - 1)) * i;
    return { x: r1(x), y: r1(y), r: r1(5 + k * 0.6), fill: BALL_FILLS[(i + k) % 4] };
  });
});

function Tree() {
  const cx = 100;
  const clips: ReactElement[] = [];
  const tiers: ReactElement[] = [];
  for (let k = TIERS.length - 1; k >= 0; k--) {
    const [top, base, half] = TIERS[k];
    const d = tierOutline(cx, top, base, half);
    clips.push(
      <clipPath key={k} id={`xmTier${k}`}>
        <path d={d} />
      </clipPath>,
    );
    const n = Math.max(4, Math.round(half / 11));
    const step = (2 * half) / n;
    const snowTips = Array.from({ length: n }, (_, i) => (
      <ellipse key={i} cx={r1(cx - half + step * (i + 0.5))} cy={r1(base + step / 2.6 - 2)} rx={r1(step * 0.34)} ry="2.6" fill="#f2f8ff" opacity=".95" />
    ));
    // A string of lights sagging across the lower part of the tier.
    const y0 = top + (base - top) * 0.5;
    const w0 = half * 0.5 * 0.9;
    const a: Pt = [cx - w0, y0];
    const b: Pt = [cx + w0 * 1.4, y0 + (base - top) * 0.3];
    const c: Pt = [cx, y0 + (base - top) * 0.32];
    const nb = Math.max(4, Math.round(half / 12));
    tiers.push(
      <g key={k}>
        <path d={d} fill="url(#xmFir)" />
        <g clipPath={`url(#xmTier${k})`}>
          <rect x={cx + 2} y={top} width={half + 6} height={base - top + 16} fill="#021a1c" opacity=".3" />
          <path d={`M${cx} ${top} L${cx - half * 0.5} ${base}`} stroke="#6fe0b8" strokeOpacity=".12" strokeWidth="6" />
        </g>
        {snowTips}
        <path d={`M${r1(a[0])} ${r1(a[1])} Q${r1(c[0])} ${r1(c[1])} ${r1(b[0])} ${r1(b[1])}`} stroke="#0c2a26" strokeOpacity=".7" strokeWidth="1" fill="none" />
        {Array.from({ length: nb }, (_, q) => {
          const [px, py] = quad(a, c, b, (q + 0.5) / nb);
          return <Bulb key={q} x={px} y={py + 2} color={WARM[(q + k) % 4]} r={2.4} />;
        })}
      </g>,
    );
  }
  return (
    <svg className="xmTree" viewBox="0 0 200 460" aria-hidden focusable="false">
      <defs>{clips}</defs>
      <circle className="xmTreeGlow" cx="100" cy="250" r="160" fill="url(#xmTreeGlow)" />
      <rect x="88" y="414" width="24" height="44" fill="url(#xmTrunk)" />
      {tiers}
      {ORNAMENTS.map((o, i) => (
        <g key={i} className="xmOrn" style={{ "--d": `${r1(3 + (i % 4) * 0.6)}s`, "--w": `${r1(-i * 0.6)}s` } as V}>
          <path d={`M${o.x} ${r1(o.y - o.r - 7)} V${r1(o.y - o.r)}`} stroke="#e8c36a" strokeWidth="1" />
          <Bauble cx={o.x} cy={o.y} r={o.r} fill={o.fill} />
        </g>
      ))}
      <circle className="xmStarGlow" cx="100" cy="30" r="46" fill="url(#xmStarHalo)" />
      <g className="xmRays" stroke="#fff3c0" strokeLinecap="round" opacity=".7">
        <path d="M100 -10V70M60 30H140" strokeWidth="1.1" />
        <path d="M76 6L124 54M124 6L76 54" strokeWidth=".7" />
      </g>
      <path d={starPath(100, 30, 16, 6.6)} fill="url(#xmStar)" stroke="#fff3c0" strokeWidth=".8" strokeLinejoin="round" />
      <path d="M6 458 Q50 440 100 444 Q150 440 194 458 V462H6Z" fill="url(#xmSnow)" opacity=".97" />
      <Present x={18} y={428} w={32} h={31} color="#c92a3c" ribbon="#f4d68c" />
      <Present x={54} y={444} w={20} h={15} color="#2563b0" ribbon="#eef4ff" />
      <Present x={132} y={434} w={28} h={25} color="#e9c060" ribbon="#c92a3c" />
      <Present x={164} y={446} w={22} h={13} color="#e9eff8" ribbon="#1f7a55" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Santa, sleigh and reindeer (flying left to right)                  */
/* ------------------------------------------------------------------ */

/** A leaping reindeer, facing right; legs swing in pairs. */
function Reindeer({ x, y, i, lead }: { x: number; y: number; i: number; lead?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="xmDeerBob" style={{ "--w": `${r1(-i * 0.37)}s` } as V}>
        <g className="xmLeg" stroke="#4a2e1c" strokeWidth="4" strokeLinecap="round" fill="none">
          <path d="M60 38 L72 48 L80 46" />
          <path d="M24 38 L10 44 L4 41" />
        </g>
        <g className="xmLeg xmLegB" stroke="#6b4429" strokeWidth="4" strokeLinecap="round" fill="none">
          <path d="M56 40 L66 54" />
          <path d="M28 40 L16 52" />
        </g>
        <ellipse cx="42" cy="31" rx="27" ry="11.5" fill="url(#xmDeer)" />
        <ellipse cx="44" cy="37" rx="18" ry="4.5" fill="#ecd9bb" opacity=".55" />
        <path d="M16 26 q-6 -4 -7 2 q4 3 7 0Z" fill="#f2e4cf" />
        <path d="M58 26 Q66 14 74 9 L81 15 Q73 24 66 36Z" fill="#8c5c3b" />
        <ellipse cx="84" cy="12" rx="10.5" ry="6" fill="#9c6b46" transform="rotate(14 84 12)" />
        <path d="M77 6 q-5 -6 1 -7 q2 4 -1 7Z" fill="#6b4429" />
        <g stroke="#dcb47d" strokeWidth="1.8" strokeLinecap="round" fill="none">
          <path d="M80 5 L75 -7 L69 -11 M75 -7 L78 -15" />
          <path d="M85 4 L88 -8 L94 -12 M88 -8 L86 -16" />
        </g>
        <path d="M60 22 Q67 30 61 38" stroke="#e8c05e" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <circle cx="62" cy="39" r="2" fill="#f0c869" />
        <circle cx="86" cy="9.5" r="1" fill="#1b1010" />
        {lead && <circle className="xmNose" cx="95" cy="15" r="8.5" fill="#ff4046" opacity=".4" />}
        <circle cx="95" cy="15" r="2.6" fill={lead ? "#ff3b3b" : "#4a2e1c"} />
      </g>
    </g>
  );
}

const TRAIL = Array.from({ length: 9 }, (_, i) => ({
  x: -12 - i * 30,
  y: 104 + (i % 3) * 5,
  r: r1(1.1 + rand() * 1.4),
  w: r1(-rand() * 1.6),
  color: i % 2 ? "#fff2c0" : "#d2e8ff",
}));

function Santa() {
  return (
    <div className="lgLayer xmLane" aria-hidden>
      <div className="xmSanta">
        <div className="xmSantaArc">
          <div className="xmSantaBob">
            <svg viewBox="0 -18 520 150">
              {Array.from({ length: 12 }, (_, i) => (
                <circle
                  key={i}
                  className="xmPuff"
                  cx="12"
                  cy={104 + (i % 3) * 3}
                  r={6 + (i % 4)}
                  fill="url(#xmPuff)"
                  style={{ "--w": `${r1(-i * 0.35)}s`, "--dy": `${(i % 2 ? -1 : 1) * (4 + (i % 5) * 3)}px` } as V}
                />
              ))}
              {TRAIL.map((g, i) => (
                <circle key={`t${i}`} className="xmTwinkle" cx={g.x} cy={g.y} r={g.r} fill={g.color} style={{ "--w": `${g.w}s` } as V} />
              ))}
              <path d="M148 40 Q186 50 214 52 M214 52 Q262 48 314 42 M314 42 Q364 38 414 32" stroke="#e8c05e" strokeWidth="1.2" fill="none" opacity=".85" />
              <g className="xmSleigh">
                {/* sack of presents behind Santa */}
                <path d="M28 52 Q20 18 46 14 Q70 16 66 52Z" fill="url(#xmSack)" />
                <path d="M36 20 Q46 14 58 20" stroke="#d9a548" strokeWidth="3" fill="none" strokeLinecap="round" />
                <rect x="34" y="4" width="14" height="14" rx="2" fill="#1f7a55" />
                <rect x="39.5" y="4" width="3" height="14" fill="#f4d68c" />
                <rect x="50" y="8" width="12" height="11" rx="2" fill="#e9c060" />
                <rect x="54.5" y="8" width="3" height="11" fill="#c92a3c" />
                {/* Santa */}
                <path d="M84 68 Q82 42 98 37 L112 37 Q127 43 124 68Z" fill="url(#xmCoat)" />
                <rect x="84" y="56" width="40" height="5" fill="#2a1a1a" />
                <rect x="100" y="55" width="7" height="7" rx="1.2" fill="#e8c05e" />
                <path d="M84 66 H124" stroke="#fff" strokeWidth="3" />
                <path d="M118 46 Q133 46 146 40" stroke="#b81f31" strokeWidth="7" fill="none" strokeLinecap="round" />
                <circle cx="148" cy="40" r="4" fill="#fff" />
                <circle cx="105" cy="26" r="9.5" fill="#f4cfae" />
                <path d="M95.5 27 Q96 45 105 47 Q114 45 114.5 27 Q105 33 95.5 27Z" fill="#fff" />
                <path d="M99 30 q3 2 6 0 q3 2 6 0" stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round" />
                <circle cx="105" cy="27.5" r="2" fill="#f0a58f" />
                <circle cx="101.5" cy="23.5" r=".9" fill="#2a1a1a" />
                <circle cx="108.5" cy="23.5" r=".9" fill="#2a1a1a" />
                <path d="M95 19 Q96 2 110 3 Q118 5 115 19Z" fill="#d6303f" />
                <path d="M109 4 Q98 -3 90 6" stroke="#d6303f" strokeWidth="6" fill="none" strokeLinecap="round" />
                <circle cx="89" cy="7" r="3.8" fill="#fff" />
                <rect x="93" y="16" width="24" height="6.5" rx="3.2" fill="#fff" />
                {/* sleigh: high back on the left, curled front on the right */}
                <path d="M22 42 Q16 90 52 94 L146 94 Q172 92 178 62 Q180 48 168 46 Q166 66 146 68 L62 68 Q48 68 44 54 Q40 42 22 42Z" fill="url(#xmSleigh)" />
                <path d="M22 42 Q40 42 44 54 Q48 68 62 68 L146 68 Q166 66 168 46" stroke="#f0c869" strokeWidth="3" fill="none" strokeLinecap="round" />
                <path d="M58 82 Q100 88 152 80" stroke="#f0c869" strokeWidth="1.6" fill="none" opacity=".8" strokeLinecap="round" />
                <circle cx="168" cy="46" r="3" fill="#f0c869" />
                <path d="M10 110 L158 110 Q188 110 188 88 Q188 78 178 80" stroke="#f0c869" strokeWidth="4" fill="none" strokeLinecap="round" />
                <path d="M56 94 L52 110 M136 94 L140 110" stroke="#f0c869" strokeWidth="3" strokeLinecap="round" />
              </g>
              <Reindeer x={202} y={30} i={2} />
              <Reindeer x={302} y={20} i={1} />
              <Reindeer x={402} y={10} i={0} lead />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The whole scene, in paint order. */
export default function ChristmasScene() {
  return (
    <>
      <ChristmasDefs />
      <Sky />
      <FairyLights />
      <HangingBaubles />
      <Village />
      <Tree />
      <Santa />
    </>
  );
}
