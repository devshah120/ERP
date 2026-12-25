"use client";

import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { seasonById, seasonFor, type Season, type SeasonEffect } from "@/lib/seasons";

/**
 * Season and festival touches for the sign-in screen: a greeting and a canvas
 * of falling snow, rain, petals, kites, colour, fireworks… drawn behind the
 * navy panel's text. The season is read on the visitor's device after the
 * page loads (the server never guesses their date). `?season=<id>` previews
 * one, `?season=off` turns it off. Reduced motion shows one still frame.
 */

const noop = () => () => {};

function currentSeasonId(): string {
  const wanted = new URLSearchParams(window.location.search).get("season");
  if (wanted === "off") return "";
  if (wanted && seasonById(wanted)) return wanted;
  return seasonFor(new Date()).id;
}

export function useSeason(): Season | null {
  const id = useSyncExternalStore(noop, currentSeasonId, () => "");
  return id ? seasonById(id) : null;
}

function accentStyle(season: Season): CSSProperties {
  return { "--season-a": season.accent[0], "--season-b": season.accent[1] } as CSSProperties;
}

/** The greeting card on the navy panel. */
export function SeasonGreeting({ season }: { season: Season }) {
  return (
    <div className="auSeason" style={accentStyle(season)} role="note">
      <b className="auSeasonTitle">{season.title}</b>
      <span>{season.message}</span>
    </div>
  );
}

/** The greeting as one line above the form, for phones (the panel is hidden there). */
export function SeasonChip({ season }: { season: Season }) {
  return (
    <div className="auSeasonChip" style={accentStyle(season)} role="note">
      <b>{season.title}</b>
      <span>{season.message}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Effects engine                                                     */
/* ------------------------------------------------------------------ */

interface P {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  vr: number;
  phase: number;
  life: number;
  max: number;
  color: string;
  alpha: number;
  crystal?: boolean;
}

interface Spark extends P {
  trail: number;
}

interface Rocket {
  x: number;
  y: number;
  vy: number;
  apex: number;
  hue: number;
  gold: boolean;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

const PETALS = ["#ffc4dd", "#ffadd0", "#ffd6e7", "#fff0f5", "#ffb7c5"];
const LEAVES = ["#e8742f", "#d9541e", "#f2a33a", "#b5481b", "#e0b040"];
const TRICOLOUR = ["#ff9933", "#ffffff", "#138808", "#ff9933", "#ffffff", "#138808", "#2e4fbf"];
const HOLI = ["#ff3f8e", "#ffd400", "#21c46b", "#2f9bff", "#ff7a1a", "#b44dff"];
const KITES = ["#ff4d6d", "#ffb703", "#4cc9f0", "#80ed99", "#f72585", "#ff8500"];

/** Particles per 10,000 px² of panel. */
const DENSITY: Record<SeasonEffect, number> = {
  snow: 0.9,
  rain: 1.1,
  petals: 0.28,
  leaves: 0.22,
  motes: 0.35,
  tricolour: 0.45,
  holi: 0.1,
  kites: 0.035,
  fireworks: 0.25,
  diwali: 0.3,
};

function spawn(effect: SeasonEffect, w: number, h: number, initial: boolean): P {
  const p: P = {
    x: rand(0, w),
    y: initial ? rand(0, h) : rand(-40, -10),
    vx: 0,
    vy: 0,
    r: 2,
    rot: rand(0, Math.PI * 2),
    vr: 0,
    phase: rand(0, Math.PI * 2),
    life: 0,
    max: Infinity,
    color: "#fff",
    alpha: 1,
  };
  switch (effect) {
    case "snow":
      p.r = rand(1, 3.4);
      p.vy = rand(18, 48) * (p.r / 2.4);
      p.alpha = rand(0.45, 0.95);
      p.crystal = Math.random() < 0.12;
      if (p.crystal) p.r = rand(4, 7);
      p.vr = rand(-0.6, 0.6);
      break;
    case "rain":
      p.r = rand(10, 22);
      p.vy = rand(520, 780);
      p.vx = -90;
      p.alpha = rand(0.25, 0.55);
      if (!initial) p.x = rand(0, w + 120);
      break;
    case "petals":
      p.r = rand(4, 7);
      p.vy = rand(22, 50);
      p.vr = rand(-1.4, 1.4);
      p.color = pick(PETALS);
      p.alpha = rand(0.7, 1);
      break;
    case "leaves":
      p.r = rand(6, 11);
      p.vy = rand(26, 58);
      p.vr = rand(-1.6, 1.6);
      p.color = pick(LEAVES);
      p.alpha = rand(0.75, 1);
      break;
    case "tricolour":
      p.r = rand(3, 6);
      p.vy = rand(40, 85);
      p.vr = rand(-4, 4);
      p.color = pick(TRICOLOUR);
      p.alpha = rand(0.75, 1);
      break;
    case "motes":
    case "diwali":
    case "fireworks":
      // Embers / warm motes that rise and flicker.
      p.y = initial ? rand(0, h) : h + rand(5, 30);
      p.r = rand(0.8, 2.4);
      p.vy = -rand(10, 32);
      p.color = effect === "motes" ? pick(["#ffe29a", "#ffd166", "#fff3c4"]) : effect === "diwali" ? pick(["#ffd36e", "#ffb347", "#ffe8a3"]) : "#ffffff";
      p.alpha = rand(0.3, 0.85);
      break;
    case "holi":
      // A cloud of gulal that blooms and fades.
      p.y = rand(h * 0.1, h);
      p.r = rand(14, 30);
      p.vy = -rand(6, 18);
      p.vx = rand(-8, 8);
      p.max = rand(4, 8);
      p.life = initial ? rand(0, p.max) : 0;
      p.color = pick(HOLI);
      break;
    case "kites":
      p.x = initial ? rand(0, w) : -40;
      p.y = rand(h * 0.08, h * 0.55);
      p.r = rand(13, 24);
      p.vx = rand(14, 30);
      p.color = pick(KITES);
      p.rot = rand(-0.35, 0.35);
      break;
  }
  return p;
}

function drawLeaf(ctx: CanvasRenderingContext2D, r: number) {
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(r * 0.9, -r * 0.2, 0, r);
  ctx.quadraticCurveTo(-r * 0.9, -r * 0.2, 0, -r);
  ctx.fill();
  ctx.strokeStyle = "rgba(90,40,10,0.35)";
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(0, r * 1.15);
  ctx.stroke();
}

function drawCrystal(ctx: CanvasRenderingContext2D, r: number) {
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const cx = Math.cos(a);
    const sy = Math.sin(a);
    ctx.moveTo(0, 0);
    ctx.lineTo(cx * r, sy * r);
    // two little barbs on each arm
    const bx = cx * r * 0.6;
    const by = sy * r * 0.6;
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(a + 0.6) * r * 0.3, by + Math.sin(a + 0.6) * r * 0.3);
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(a - 0.6) * r * 0.3, by + Math.sin(a - 0.6) * r * 0.3);
  }
  ctx.stroke();
}

function drawKite(ctx: CanvasRenderingContext2D, p: P, t: number) {
  const r = p.r;
  ctx.fillStyle = p.color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(r * 0.72, 0);
  ctx.lineTo(0, r * 1.05);
  ctx.lineTo(-r * 0.72, 0);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(0, r * 1.05);
  ctx.moveTo(-r * 0.72, 0);
  ctx.lineTo(r * 0.72, 0);
  ctx.stroke();
  // wavy tail
  ctx.strokeStyle = "rgba(255,255,255,0.6)";
  ctx.beginPath();
  ctx.moveTo(0, r * 1.05);
  for (let i = 1; i <= 8; i++) {
    ctx.lineTo(Math.sin(t * 4 + p.phase + i * 0.9) * 4, r * 1.05 + i * (r * 0.32));
  }
  ctx.stroke();
  // the string trailing down-left, out of the panel
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.beginPath();
  ctx.moveTo(0, r * 0.2);
  ctx.quadraticCurveTo(-r * 3, r * 6, -r * 8, r * 16);
  ctx.stroke();
}

function burst(sparks: Spark[], x: number, y: number, hue: number, gold: boolean) {
  const n = Math.round(rand(38, 60));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand(-0.05, 0.05);
    const s = rand(55, 150);
    sparks.push({
      x,
      y,
      vx: Math.cos(a) * s,
      vy: Math.sin(a) * s,
      r: rand(1, 2),
      rot: 0,
      vr: 0,
      phase: 0,
      life: 0,
      max: rand(1.1, 1.9),
      color: gold ? `hsl(${rand(35, 50)} 100% ${rand(60, 75)}%)` : `hsl(${hue + rand(-15, 15)} 100% 65%)`,
      alpha: 1,
      trail: 0,
    });
  }
}

export function SeasonCanvas({ effect }: { effect: SeasonEffect }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let w = 0;
    let h = 0;
    let parts: P[] = [];
    const sparks: Spark[] = [];
    const rockets: Rocket[] = [];
    let nextRocket = 0.6;
    let t = 0;
    let raf = 0;
    let last = performance.now();
    const usesFireworks = effect === "fireworks" || effect === "diwali";

    function resize() {
      const rect = canvas!.parentElement!.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = rect.width;
      h = rect.height;
      canvas!.width = Math.round(w * dpr);
      canvas!.height = Math.round(h * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(4, Math.round(((w * h) / 10000) * DENSITY[effect]));
      parts = Array.from({ length: count }, () => spawn(effect, w, h, true));
      if (still) {
        if (usesFireworks) {
          burst(sparks, w * 0.3, h * 0.25, 45, true);
          burst(sparks, w * 0.72, h * 0.18, 320, effect === "diwali");
          sparks.forEach((s) => {
            s.x += s.vx * 0.5;
            s.y += s.vy * 0.5;
            s.life = 0.5;
          });
        }
        draw();
      }
    }

    function step(dt: number) {
      t += dt;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        p.life += dt;
        switch (effect) {
          case "snow":
            p.x += (Math.sin(t * 0.8 + p.phase) * 14 + p.vx) * dt;
            p.y += p.vy * dt;
            p.rot += p.vr * dt;
            break;
          case "petals":
          case "leaves":
            p.x += (Math.sin(t * 1.1 + p.phase) * 28 + 10) * dt;
            p.y += p.vy * dt;
            p.rot += p.vr * dt;
            break;
          case "tricolour":
            p.x += Math.sin(t * 2 + p.phase) * 20 * dt;
            p.y += p.vy * dt;
            p.rot += p.vr * dt;
            break;
          case "kites":
            p.x += p.vx * dt;
            p.y += Math.sin(t * 0.9 + p.phase) * 10 * dt;
            p.rot = Math.sin(t * 1.3 + p.phase) * 0.28;
            break;
          default:
            p.x += p.vx * dt + Math.sin(t + p.phase) * 6 * dt;
            p.y += p.vy * dt;
        }
        const gone =
          p.y > h + 30 || p.x > w + 60 || p.x < -140 || (p.vy < 0 && p.y < -30) || p.life > p.max;
        if (gone) parts[i] = spawn(effect, w, h, false);
      }

      if (usesFireworks) {
        nextRocket -= dt;
        if (nextRocket <= 0) {
          rockets.push({
            x: rand(w * 0.12, w * 0.88),
            y: h + 10,
            vy: -rand(260, 360),
            apex: rand(h * 0.12, h * 0.42),
            hue: rand(0, 360),
            gold: effect === "diwali" && Math.random() < 0.6,
          });
          nextRocket = rand(0.7, 1.6);
        }
        for (let i = rockets.length - 1; i >= 0; i--) {
          const r = rockets[i];
          r.y += r.vy * dt;
          if (r.y <= r.apex) {
            burst(sparks, r.x, r.y, r.hue, r.gold);
            rockets.splice(i, 1);
          }
        }
        for (let i = sparks.length - 1; i >= 0; i--) {
          const s = sparks[i];
          s.life += dt;
          s.vx *= 1 - 1.4 * dt;
          s.vy = s.vy * (1 - 1.4 * dt) + 60 * dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          if (s.life > s.max) sparks.splice(i, 1);
        }
      }
    }

    function draw() {
      ctx!.clearRect(0, 0, w, h);
      for (const p of parts) {
        ctx!.save();
        ctx!.translate(p.x, p.y);
        switch (effect) {
          case "snow":
            ctx!.globalAlpha = p.alpha;
            if (p.crystal) {
              ctx!.rotate(p.rot);
              drawCrystal(ctx!, p.r);
            } else {
              ctx!.fillStyle = "#ffffff";
              ctx!.beginPath();
              ctx!.arc(0, 0, p.r, 0, Math.PI * 2);
              ctx!.fill();
            }
            break;
          case "rain":
            ctx!.globalAlpha = p.alpha;
            ctx!.strokeStyle = "#b9d4ff";
            ctx!.lineWidth = 1;
            ctx!.beginPath();
            ctx!.moveTo(0, 0);
            ctx!.lineTo(p.vx * 0.03, p.r);
            ctx!.stroke();
            break;
          case "petals":
            ctx!.globalAlpha = p.alpha;
            ctx!.rotate(p.rot);
            ctx!.scale(1, Math.abs(Math.cos(t * 1.5 + p.phase)) * 0.6 + 0.4);
            ctx!.fillStyle = p.color;
            ctx!.beginPath();
            ctx!.ellipse(0, 0, p.r, p.r * 0.6, 0, 0, Math.PI * 2);
            ctx!.fill();
            break;
          case "leaves":
            ctx!.globalAlpha = p.alpha;
            ctx!.rotate(p.rot);
            ctx!.scale(Math.cos(t * 1.2 + p.phase), 1);
            ctx!.fillStyle = p.color;
            drawLeaf(ctx!, p.r);
            break;
          case "tricolour":
            ctx!.globalAlpha = p.alpha;
            ctx!.rotate(p.rot);
            ctx!.scale(1, Math.cos(t * 3 + p.phase));
            ctx!.fillStyle = p.color;
            ctx!.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9);
            break;
          case "kites":
            ctx!.rotate(p.rot);
            drawKite(ctx!, p, t);
            break;
          case "holi": {
            const k = p.life / p.max;
            const radius = p.r * (0.6 + k * 1.6);
            ctx!.globalAlpha = Math.sin(Math.PI * Math.min(1, k)) * 0.45;
            const g = ctx!.createRadialGradient(0, 0, 0, 0, 0, radius);
            g.addColorStop(0, p.color);
            g.addColorStop(1, "transparent");
            ctx!.fillStyle = g;
            ctx!.beginPath();
            ctx!.arc(0, 0, radius, 0, Math.PI * 2);
            ctx!.fill();
            break;
          }
          default: {
            // embers / motes with a soft glow and flicker
            ctx!.globalAlpha = p.alpha * (0.6 + 0.4 * Math.sin(t * 3 + p.phase));
            ctx!.fillStyle = p.color;
            ctx!.shadowColor = p.color;
            ctx!.shadowBlur = 8;
            ctx!.beginPath();
            ctx!.arc(0, 0, p.r, 0, Math.PI * 2);
            ctx!.fill();
          }
        }
        ctx!.restore();
      }

      if (usesFireworks) {
        ctx!.save();
        for (const r of rockets) {
          ctx!.globalAlpha = 0.9;
          ctx!.strokeStyle = r.gold ? "#ffd36e" : `hsl(${r.hue} 100% 75%)`;
          ctx!.lineWidth = 1.5;
          ctx!.beginPath();
          ctx!.moveTo(r.x, r.y);
          ctx!.lineTo(r.x, r.y + 14);
          ctx!.stroke();
        }
        ctx!.globalCompositeOperation = "lighter";
        for (const s of sparks) {
          ctx!.globalAlpha = Math.max(0, 1 - s.life / s.max);
          ctx!.fillStyle = s.color;
          ctx!.beginPath();
          ctx!.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx!.fill();
        }
        ctx!.restore();
      }
    }

    function frame(now: number) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      step(dt);
      draw();
      raf = requestAnimationFrame(frame);
    }

    function onVisibility() {
      cancelAnimationFrame(raf);
      if (!document.hidden && !still) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    }

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement!);
    if (!still) raf = requestAnimationFrame(frame);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [effect]);

  return <canvas ref={ref} className="auSeasonCanvas" aria-hidden />;
}

/** The panel's season layer: the effects canvas and the greeting. */
export function SeasonPanel() {
  const season = useSeason();
  if (!season) return null;
  return (
    <>
      <SeasonCanvas effect={season.effect} />
      <SeasonGreeting season={season} />
    </>
  );
}

/** The phone greeting above the form. */
export function SeasonMobile() {
  const season = useSeason();
  return season ? <SeasonChip season={season} /> : null;
}
