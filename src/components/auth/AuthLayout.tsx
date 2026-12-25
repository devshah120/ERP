import Link from "next/link";
import type { ReactNode } from "react";
import NexoraLogo from "@/components/ui/NexoraLogo";
import { IconArrowLeft, IconCheck, IconShield, IconUsers, IconWallet } from "@/components/icons";
import { SeasonMobile, SeasonPanel } from "./Seasonal";

/**
 * Frame for every signed-out page, in the landing page's look: a soft white-
 * to-blue page with faint orbits, and a white card holding a deep navy panel
 * (logo, headline, pitch, a glowing globe with floating workspace cards) on
 * the left and the task on the right. Below 900px the panel is hidden and
 * the card holds just the form. The card figures are illustrations.
 * `seasonal` adds the season / festival greeting and effects (`Seasonal.tsx`).
 */
export default function AuthLayout({
  children,
  topRight,
  wide = false,
  headline = DEFAULT_HEADLINE,
  lead = DEFAULT_LEAD,
  tagline = "Your business, in one place.",
  seasonal = false,
}: {
  children: ReactNode;
  topRight?: ReactNode;
  wide?: boolean;
  /** The headline lines on the visual panel; the last one is highlighted. */
  headline?: string[];
  /** The paragraph under the headline. */
  lead?: string;
  /** The short closing line under the paragraph. */
  tagline?: string;
  /** Show the season / festival greeting and effects. */
  seasonal?: boolean;
}) {
  const last = headline.length - 1;
  return (
    <div className="auPage">
      <PageOrbits />
      <div className={`auCard ${wide ? "auCardWide" : ""}`}>
        <aside className="auVisual" aria-hidden>
          <PanelGlobe />

          <div className="auLogo">
            <NexoraLogo onDark />
          </div>

          {seasonal && <SeasonPanel />}

          <div className="auPitch">
            <span className="auEyebrow">
              <span className="auPulse" /> Next-generation ERP &amp; HRMS
            </span>
            <h2>
              {headline.map((line, i) => (
                <span key={line} className={i === last ? "auHighlight" : undefined}>
                  {line}
                </span>
              ))}
            </h2>
            <p>{lead}</p>
            {tagline && <p className="auTagline">{tagline}</p>}
          </div>

          {/* In their own row under the text, so they never cover it */}
          <div className="auFloats">
            <div className="auFloat auFloatSales">
              <span className="auFloatIcon auFloatIconBlue">
                <IconWallet />
              </span>
              <span>
                <small>Sales this month</small>
                <b className="auFloatBig">₹ 18.4L</b>
              </span>
            </div>
            <div className="auFloat auFloatPeople">
              <span className="auFloatIcon">
                <IconUsers />
              </span>
              <span>
                <small>Attendance today</small>
                <b className="auFloatBig">236 / 248</b>
              </span>
            </div>
            <div className="auFloat auFloatActivity">
              <span className="auFloatIcon">
                <IconCheck />
              </span>
              <span>
                <small>Payroll · November</small>
                <b className="auFloatBig">Approved</b>
              </span>
            </div>
          </div>

          <div className="auTrust">
            <span>
              <IconShield /> Bank-grade security
            </span>
            <span>GST-ready books</span>
            <span>ERP + HRMS</span>
          </div>
        </aside>

        <main className="auBody">
          <div className="auTop">
            <Link href="/" className="auHome">
              <IconArrowLeft /> Home
            </Link>
            {topRight && <div className="auTopRight">{topRight}</div>}
          </div>
          <div className="auFormWrap">
            <div className="auMobileLogo">
              <NexoraLogo />
            </div>
            {seasonal && <SeasonMobile />}
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}

const DEFAULT_HEADLINE = ["The next-generation", "system for", "smarter business."];
const DEFAULT_LEAD =
  "Sales, stock and GST accounts with HRMS, attendance and payroll — all in one connected workspace: quick, secure and intelligent.";

/** Faint orbit rings and dots behind the card, echoing the landing page. */
function PageOrbits() {
  return (
    <svg className="auPageOrbits" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
      <g fill="none" strokeWidth="1">
        <ellipse cx="600" cy="420" rx="640" ry="210" stroke="#1e2a55" strokeOpacity="0.12" transform="rotate(-10 600 420)" />
        <ellipse cx="600" cy="420" rx="700" ry="170" stroke="#1e2a55" strokeOpacity="0.08" transform="rotate(7 600 420)" />
        <ellipse cx="600" cy="420" rx="760" ry="260" stroke="#64748b" strokeOpacity="0.25" strokeDasharray="2 9" />
      </g>
    </svg>
  );
}

/** The glowing globe in the panel's lower corner. */
function PanelGlobe() {
  const dots: [number, number][] = [
    [250, 200], [300, 240], [340, 190], [215, 280], [370, 290], [290, 330], [400, 230],
  ];
  return (
    <svg className="auGlobe" viewBox="0 0 600 600" aria-hidden focusable="false">
      <defs>
        <radialGradient id="auSphere" cx="35%" cy="28%" r="80%">
          <stop offset="0" stopColor="#c7d7ff" />
          <stop offset="0.45" stopColor="#5b7cfa" />
          <stop offset="0.85" stopColor="#1b2f7a" />
          <stop offset="1" stopColor="#0f1a3a" />
        </radialGradient>
        <radialGradient id="auHalo" cx="50%" cy="50%" r="50%">
          <stop offset="0.55" stopColor="#3b82f6" stopOpacity="0.45" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="auCity">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.4" stopColor="#9cc0ff" />
          <stop offset="1" stopColor="#9cc0ff" stopOpacity="0" />
        </radialGradient>
        <clipPath id="auClip">
          <circle cx="300" cy="300" r="200" />
        </clipPath>
      </defs>
      <circle cx="300" cy="300" r="270" fill="url(#auHalo)" />
      <circle cx="300" cy="300" r="200" fill="url(#auSphere)" />
      <g clipPath="url(#auClip)" fill="none" stroke="#ffffff" strokeOpacity="0.28" strokeWidth="1">
        {[35, 80, 125, 165, 195].map((rx) => (
          <ellipse key={rx} cx="300" cy="300" rx={rx} ry="200" />
        ))}
        {[-140, -80, -20, 40, 100, 160].map((dy) => (
          <ellipse key={dy} cx="300" cy={300 + dy} rx={Math.sqrt(200 * 200 - dy * dy)} ry="18" />
        ))}
      </g>
      <g clipPath="url(#auClip)">
        {dots.map(([x, y], i) => (
          <circle key={i} className="auCity" style={{ animationDelay: `${i * 0.4}s` }} cx={x} cy={y} r="12" fill="url(#auCity)" />
        ))}
      </g>
      <g fill="none" strokeWidth="1.2">
        <ellipse cx="300" cy="300" rx="290" ry="90" stroke="#ffffff" strokeOpacity="0.35" transform="rotate(-14 300 300)" />
        <ellipse cx="300" cy="300" rx="285" ry="70" stroke="#ffffff" strokeOpacity="0.2" transform="rotate(10 300 300)" />
      </g>
    </svg>
  );
}
