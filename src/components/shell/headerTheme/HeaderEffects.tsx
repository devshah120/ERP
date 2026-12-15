"use client";

import { useEffect, useRef } from "react";
import {
  HEADER_THEME_BY_ID,
  INTENSITY_FACTOR,
  type EffectIntensity,
  type HeaderThemeId,
  type ParticleKind,
} from "@/lib/shell/headerThemes";

/**
 * The theme's decorations and particle canvas. Sits behind the header's
 * content (`z-index: -1` inside the header's stacking context) and never takes
 * clicks. Used by the real header and by the picker's small previews.
 */
export default function HeaderEffects({
  theme,
  intensity = "balanced",
  motion = true,
}: {
  theme: HeaderThemeId;
  intensity?: EffectIntensity;
  motion?: boolean;
}) {
  if (theme === "classic") return null;
  return (
    <div className="hfx" aria-hidden>
      <Decorations theme={theme} />
      <ParticleCanvas theme={theme} intensity={intensity} motion={motion} />
    </div>
  );
}

const BULB_COLORS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#ec4899", "#f97316"];

function Decorations({ theme }: { theme: HeaderThemeId }) {
  switch (theme) {
    case "winter":
      return (
        <>
          <span className="hfxFrost" />
          <svg className="hfxDrift" viewBox="0 0 400 12" preserveAspectRatio="none">
            <path d="M0 12 V7 Q20 2 40 6 T80 5 T120 7 T160 4 T200 6 T240 5 T280 7 T320 4 T360 6 T400 5 V12 Z" />
          </svg>
        </>
      );
    case "festive":
      return (
        <div className="hfxLights">
          <svg className="hfxWire" viewBox="0 0 400 14" preserveAspectRatio="none">
            <path d="M0 3 Q12.5 11 25 3 T50 3 T75 3 T100 3 T125 3 T150 3 T175 3 T200 3 T225 3 T250 3 T275 3 T300 3 T325 3 T350 3 T375 3 T400 3" />
          </svg>
          <div className="hfxBulbs">
            {Array.from({ length: 48 }, (_, i) => (
              <span
                key={i}
                style={{
                  ["--bulb" as string]: BULB_COLORS[i % BULB_COLORS.length],
                  animationDelay: `${(i * 0.37) % 2.4}s`,
                }}
              />
            ))}
          </div>
        </div>
      );
    case "aurora":
      return (
        <>
          <span className="hfxAurora hfxAurora1" />
          <span className="hfxAurora hfxAurora2" />
          <span className="hfxAurora hfxAurora3" />
        </>
      );
    case "summer":
      return (
        <span className="hfxSun">
          <span className="hfxSunRays" />
        </span>
      );
    case "monsoon":
      return <span className="hfxClouds" />;
    case "diwali":
      return <span className="hfxGarland" />;
    case "spring":
      return <span className="hfxBloom" />;
    case "autumn":
      return <span className="hfxGlow" />;
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ particles */

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  vr: number;
  phase: number;
  alpha: number;
  color: string;
  crystal: boolean;
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);

/** Speeds are px per second. `anywhere` scatters the first batch over the whole area. */
function spawn(kind: ParticleKind, colors: string[], w: number, h: number, anywhere: boolean): Particle {
  const color = colors[Math.floor(Math.random() * colors.length)];
  const p: Particle = {
    x: rand(0, w),
    y: 0,
    vx: 0,
    vy: 0,
    r: 1,
    rot: rand(0, Math.PI * 2),
    vr: 0,
    phase: rand(0, Math.PI * 2),
    alpha: 1,
    color,
    crystal: false,
  };
  switch (kind) {
    case "snow":
      p.r = rand(0.8, 2.8);
      p.crystal = p.r > 2.2;
      p.vy = rand(9, 22) + p.r * 3;
      p.vx = rand(-4, 4);
      p.vr = rand(-0.6, 0.6);
      p.alpha = rand(0.75, 1);
      break;
    case "petal":
      p.r = rand(2.6, 4.4);
      p.vy = rand(10, 20);
      p.vx = rand(10, 26);
      p.vr = rand(-1.6, 1.6);
      p.alpha = rand(0.7, 0.95);
      break;
    case "leaf":
      p.r = rand(3.2, 5.4);
      p.vy = rand(12, 24);
      p.vx = rand(-6, 14);
      p.vr = rand(-2.2, 2.2);
      p.alpha = rand(0.75, 0.95);
      break;
    case "rain":
      p.r = rand(7, 13);
      p.vy = rand(190, 280);
      p.vx = -p.vy * 0.18;
      p.alpha = rand(0.5, 1);
      break;
    case "spark":
      p.r = rand(0.9, 2.2);
      p.vy = -rand(7, 18);
      p.vx = rand(-3, 3);
      p.vr = rand(2, 5);
      break;
    case "mote":
      p.r = rand(1, 2.6);
      p.vy = rand(-5, 5);
      p.vx = rand(4, 12);
      p.vr = rand(0.8, 2);
      p.alpha = rand(0.3, 0.7);
      break;
  }
  const rising = kind === "spark";
  if (anywhere) p.y = rand(0, h);
  else if (rising) p.y = h + p.r * 2;
  else if (kind === "mote") {
    p.x = -p.r * 2;
    p.y = rand(0, h);
  } else p.y = -p.r * 3;
  return p;
}

function offscreen(p: Particle, kind: ParticleKind, w: number, h: number) {
  const m = p.r * 4 + 4;
  if (kind === "spark") return p.y < -m;
  if (kind === "mote") return p.x > w + m || p.x < -m * 3;
  return p.y > h + m || p.x > w + m || p.x < -m * 2;
}

function draw(ctx: CanvasRenderingContext2D, kind: ParticleKind, p: Particle) {
  ctx.globalAlpha = p.alpha;
  switch (kind) {
    case "snow": {
      if (p.crystal) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        const arm = p.r * 1.9;
        for (const [width, style] of [
          [2.4, "rgba(96, 146, 205, 0.35)"],
          [1, "#ffffff"],
        ] as const) {
          ctx.lineWidth = width;
          ctx.strokeStyle = style;
          ctx.beginPath();
          for (let i = 0; i < 3; i++) {
            const a = (i * Math.PI) / 3;
            ctx.moveTo(-Math.cos(a) * arm, -Math.sin(a) * arm);
            ctx.lineTo(Math.cos(a) * arm, Math.sin(a) * arm);
          }
          ctx.stroke();
        }
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.lineWidth = 0.7;
        ctx.strokeStyle = "rgba(96, 146, 205, 0.45)";
        ctx.stroke();
      }
      break;
    }
    case "petal": {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, 0.55 + 0.35 * Math.abs(Math.sin(p.phase)));
      ctx.beginPath();
      ctx.ellipse(0, 0, p.r, p.r * 0.62, 0, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.restore();
      break;
    }
    case "leaf": {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, 0.6 + 0.4 * Math.abs(Math.cos(p.phase)));
      const r = p.r;
      ctx.beginPath();
      ctx.moveTo(-r, 0);
      ctx.quadraticCurveTo(0, -r * 0.95, r, 0);
      ctx.quadraticCurveTo(0, r * 0.95, -r, 0);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.lineWidth = 0.6;
      ctx.strokeStyle = "rgba(120, 53, 15, 0.45)";
      ctx.beginPath();
      ctx.moveTo(-r * 1.25, 0);
      ctx.lineTo(r * 0.8, 0);
      ctx.stroke();
      ctx.restore();
      break;
    }
    case "rain": {
      const len = p.r / Math.hypot(p.vx, p.vy);
      ctx.lineWidth = 1;
      ctx.strokeStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + p.vx * len, p.y + p.vy * len);
      ctx.stroke();
      break;
    }
    case "spark": {
      ctx.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(p.phase));
      const s = p.r * 2.4;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot * 0.15);
      ctx.beginPath();
      ctx.moveTo(0, -s);
      ctx.quadraticCurveTo(0, 0, s, 0);
      ctx.quadraticCurveTo(0, 0, 0, s);
      ctx.quadraticCurveTo(0, 0, -s, 0);
      ctx.quadraticCurveTo(0, 0, 0, -s);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.restore();
      break;
    }
    case "mote": {
      ctx.globalAlpha = p.alpha * (0.5 + 0.5 * Math.abs(Math.sin(p.phase)));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
      break;
    }
  }
}

function ParticleCanvas({
  theme,
  intensity,
  motion,
}: {
  theme: HeaderThemeId;
  intensity: EffectIntensity;
  motion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const config = HEADER_THEME_BY_ID.get(theme)?.particles;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !config) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { kind, density, colors } = config;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animate = motion && !reduced;
    let w = 0;
    let h = 0;
    let particles: Particle[] = [];
    let frame = 0;
    let last = 0;

    const paint = () => {
      ctx.clearRect(0, 0, w, h);
      for (const p of particles) draw(ctx, kind, p);
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      w = rect.width;
      h = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(180, Math.max(3, Math.round((w / 100) * density * INTENSITY_FACTOR[intensity])));
      particles = Array.from({ length: count }, () => spawn(kind, colors, w, h, true));
      paint();
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
      last = now;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.phase += dt * (kind === "spark" ? 3 : 1.4);
        const sway = kind === "snow" || kind === "petal" || kind === "leaf" ? Math.sin(p.phase) * 10 : 0;
        p.x += (p.vx + sway) * dt;
        p.y += (p.vy + (kind === "mote" ? Math.cos(p.phase) * 4 : 0)) * dt;
        p.rot += p.vr * dt;
        if (offscreen(p, kind, w, h)) particles[i] = spawn(kind, colors, w, h, false);
      }
      paint();
      frame = requestAnimationFrame(tick);
    };

    const start = () => {
      if (!animate || frame || document.hidden) return;
      last = 0;
      frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [config, intensity, motion]);

  if (!config) return null;
  return <canvas ref={canvasRef} className="hfxCanvas" />;
}
