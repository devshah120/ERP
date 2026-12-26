import Link from "next/link";
import type { ReactNode } from "react";
import StaffloomLogo from "@/components/ui/StaffloomLogo";
import {
  IconArrowRight,
  IconBox,
  IconCalculator,
  IconCalendar,
  IconCheck,
  IconClock,
  IconPercent,
  IconPurchase,
  IconSales,
  IconShield,
  IconStore,
  IconTrendUp,
  IconUsers,
  IconWallet,
} from "@/components/icons";
import "./landing.css";

/**
 * Public landing page (signed-out visitors at "/"): a centred hero over a
 * glowing globe with live-looking workspace cards floating on its orbits, a
 * strip of the modules, then features and a closing call to action.
 * The figures on the cards are illustrations, not data. Pure CSS animation,
 * switched off for people who prefer reduced motion.
 */
export default function Landing({ returning = false }: { returning?: boolean }) {
  // Someone signed in before: /dashboard refreshes the session, or falls back to sign-in.
  const signInHref = returning ? "/dashboard" : "/login";
  const signInLabel = returning ? "Open workspace" : "Sign in";
  return (
    <div className="lp">
      <header className="lpNav">
        <Link href="/" className="lpBrand" aria-label="Staffloom home">
          <StaffloomLogo />
        </Link>
        <nav className="lpNavLinks" aria-label="Sections">
          <a href="#modules">Modules</a>
          <a href="#features">Why Staffloom</a>
          <a href="#start">Get started</a>
        </nav>
        <div className="lpNavActions">
          <Link href={signInHref} className="lpBtn lpBtnGhost lpBtnSm">
            {signInLabel}
          </Link>
          <Link href="/register" className="lpBtn lpBtnDark lpBtnSm">
            Start free
          </Link>
        </div>
      </header>

      <section className="lpHero">
        <span className="lpEyebrow">
          <span className="lpDot" /> Next-generation ERP &amp; HRMS
        </span>
        <h1 className="lpTitle">
          The next-generation system
          <br />
          for <span className="lpGradText">smarter business</span>
        </h1>
        <p className="lpLead">
          Run sales, stock, GST accounts, people and payroll on one connected Staffloom workspace — quick, secure and
          intelligent, built for how India does business.
        </p>
        <div className="lpCtas">
          <Link href="/register" className="lpBtn lpBtnDark">
            Begin building <IconArrowRight />
          </Link>
          <Link href={signInHref} className="lpBtn lpBtnGhost">
            {returning ? signInLabel : "Sign in to workspace"}
          </Link>
        </div>

        <div className="lpStage" aria-hidden>
          <Globe />

          {/* Floating workspace cards around the globe */}
          <div className="lpCard lpActivity lpFloatA">
            <ActivityRow tone="amber" icon={<IconSales />}>
              Invoice <b>INV-000214</b> posted
            </ActivityRow>
            <ActivityRow tone="amber" icon={<IconUsers />}>
              Payroll for <b>November</b> approved
            </ActivityRow>
            <ActivityRow tone="amber" icon={<IconCheck />}>
              GSTR-1 data <b>ready to file</b>
            </ActivityRow>
          </div>

          <div className="lpCard lpUsers lpFloatB">
            <div className="lpCardLabel">Employees</div>
            <div className="lpBar">
              <span style={{ width: "72%" }} />
            </div>
            <div className="lpBig">
              248 <small className="lpUp">+12</small>
            </div>
          </div>

          <div className="lpCard lpProfit lpFloatC">
            <span className="lpProfitIcon">
              <IconWallet />
            </span>
            <div>
              <div className="lpCardLabel">Sales this month</div>
              <div className="lpBig">₹ 18.4L</div>
            </div>
          </div>

          <div className="lpCard lpChart lpFloatB">
            <div className="lpChartHead">
              <div className="lpBig">₹ 3,80,000</div>
              <span className="lpPill">Last 30 days</span>
            </div>
            <div className="lpUp lpSmall">
              <IconTrendUp /> 16.4%
            </div>
            <svg viewBox="0 0 220 56" className="lpSpark">
              <defs>
                <linearGradient id="lpSparkFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#3b6cf6" stopOpacity="0.25" />
                  <stop offset="1" stopColor="#3b6cf6" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M0 44 C20 40 30 46 48 40 S80 26 100 30 S138 38 158 22 S196 14 220 8 L220 56 L0 56Z"
                fill="url(#lpSparkFill)"
              />
              <path
                d="M0 44 C20 40 30 46 48 40 S80 26 100 30 S138 38 158 22 S196 14 220 8"
                fill="none"
                stroke="#3b6cf6"
                strokeWidth="2"
              />
              <circle cx="158" cy="22" r="3.5" fill="#3b6cf6" />
            </svg>
          </div>

          <div className="lpCard lpAnalytics lpFloatA">
            <div className="lpCardLabel">Stock analytics</div>
            <div className="lpBars">
              {[
                ["56%", 56],
                ["48%", 48],
                ["22%", 22],
                ["34%", 34],
              ].map(([label, h], i) => (
                <span key={i} style={{ height: `${Number(h) * 0.9 + 14}px` }}>
                  {label}
                </span>
              ))}
            </div>
          </div>

          <div className="lpCard lpGained lpFloatC">
            <div className="lpCardLabel">Collected today</div>
            <div className="lpBig lpBlue">₹ 2,45,300</div>
            <div className="lpSmall lpMuted">Receivables cleared</div>
          </div>
        </div>

        <div className="lpStrip" id="modules">
          {MODULES.map((m) => (
            <span key={m.name} className="lpStripItem">
              {m.icon}
              {m.name}
            </span>
          ))}
        </div>
      </section>

      <section className="lpSection" id="features">
        <div className="lpSectionHead">
          <span className="lpEyebrow">Why Staffloom</span>
          <h2>One system. Every rupee, item and employee.</h2>
          <p>Everything a growing manufacturer, wholesaler or retailer needs — connected, so nothing is typed twice.</p>
        </div>
        <div className="lpGrid">
          {FEATURES.map((f) => (
            <article key={f.title} className="lpFeature">
              <span className="lpFeatureIcon">{f.icon}</span>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="lpBand">
        {STATS.map((s) => (
          <div key={s.label}>
            <div className="lpBandValue">{s.value}</div>
            <div className="lpBandLabel">{s.label}</div>
          </div>
        ))}
      </section>

      <section className="lpFinal" id="start">
        <h2>Step into the next generation of business.</h2>
        <p>Create your workspace in minutes. Your data stays yours, secured and backed by double-entry books.</p>
        <div className="lpCtas">
          <Link href="/register" className="lpBtn lpBtnLight">
            Register your business <IconArrowRight />
          </Link>
          <Link href={signInHref} className="lpBtn lpBtnOutlineLight">
            {signInLabel}
          </Link>
        </div>
      </section>

      <footer className="lpFooter">
        <StaffloomLogo />
        <span>© {new Date().getFullYear()} Staffloom · ERP &amp; HRMS for growing businesses</span>
      </footer>
    </div>
  );
}

function ActivityRow({ icon, children, tone }: { icon: ReactNode; children: ReactNode; tone: "amber" }) {
  return (
    <div className="lpActRow">
      <span className={`lpActIcon lpTone-${tone}`}>{icon}</span>
      <span>{children}</span>
    </div>
  );
}

/** A glassy globe: shaded sphere, meridians and parallels, glowing city dots and two tilted orbits. */
function Globe() {
  const dots: [number, number][] = [
    [300, 190], [345, 230], [390, 175], [255, 260], [420, 290], [470, 220], [330, 320], [520, 300], [210, 330], [560, 240],
  ];
  return (
    <svg className="lpGlobe" viewBox="0 0 800 520" preserveAspectRatio="xMidYMin meet">
      <defs>
        <radialGradient id="lpSphere" cx="38%" cy="30%" r="75%">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.45" stopColor="#dbe5f5" />
          <stop offset="0.8" stopColor="#9fb3d6" />
          <stop offset="1" stopColor="#6d84b3" />
        </radialGradient>
        <radialGradient id="lpGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0.6" stopColor="#7aa2ff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#7aa2ff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="lpCity">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.4" stopColor="#8fb2ff" />
          <stop offset="1" stopColor="#8fb2ff" stopOpacity="0" />
        </radialGradient>
        <clipPath id="lpClip">
          <circle cx="400" cy="330" r="250" />
        </clipPath>
      </defs>

      <circle cx="400" cy="330" r="300" fill="url(#lpGlow)" />
      <circle cx="400" cy="330" r="250" fill="url(#lpSphere)" />
      <g clipPath="url(#lpClip)" fill="none" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1">
        <g>
          {[40, 90, 140, 190, 235].map((rx) => (
            <ellipse key={rx} cx="400" cy="330" rx={rx} ry="250" />
          ))}
        </g>
        {[-180, -110, -40, 30, 100, 170].map((dy) => (
          <ellipse key={dy} cx="400" cy={330 + dy} rx={Math.sqrt(Math.max(0, 250 * 250 - dy * dy))} ry="22" />
        ))}
      </g>
      <g clipPath="url(#lpClip)">
        {dots.map(([x, y], i) => (
          <circle key={i} className="lpCityDot" style={{ animationDelay: `${i * 0.35}s` }} cx={x} cy={y} r="14" fill="url(#lpCity)" />
        ))}
      </g>

      <g fill="none" strokeWidth="1.2">
        <ellipse cx="400" cy="300" rx="390" ry="120" stroke="#1e2a55" strokeOpacity="0.55" transform="rotate(-12 400 300)" />
        <ellipse cx="400" cy="330" rx="420" ry="95" stroke="#1e2a55" strokeOpacity="0.4" transform="rotate(8 400 330)" />
        <ellipse cx="400" cy="320" rx="470" ry="150" stroke="#94a3b8" strokeOpacity="0.5" strokeDasharray="2 7" />
      </g>
    </svg>
  );
}

const MODULES = [
  { name: "Sales", icon: <IconSales /> },
  { name: "Purchase", icon: <IconPurchase /> },
  { name: "Inventory", icon: <IconBox /> },
  { name: "Accounts & GST", icon: <IconPercent /> },
  { name: "Point of Sale", icon: <IconStore /> },
  { name: "Payroll", icon: <IconCalculator /> },
  { name: "Attendance", icon: <IconCalendar /> },
];

const FEATURES = [
  {
    icon: <IconSales />,
    title: "Sales to cash, connected",
    text: "Quotation, order, challan, invoice and receipt flow into each other, with stock and books updated as you post.",
  },
  {
    icon: <IconPercent />,
    title: "GST-ready accounting",
    text: "CGST, SGST and IGST worked out on every line, posted as balanced double-entry vouchers down to the paise.",
  },
  {
    icon: <IconBox />,
    title: "Live inventory",
    text: "Warehouse-wise stock, variants and barcodes, with a full movement ledger and negative-stock protection.",
  },
  {
    icon: <IconUsers />,
    title: "People & payroll",
    text: "Attendance, leave, PF, ESI, PT and TDS in one run — payslips, statutory returns and vouchers included.",
  },
  {
    icon: <IconClock />,
    title: "Approvals that fit you",
    text: "Multi-stage approvals by manager, department head, role or group, with a full trail of who signed off.",
  },
  {
    icon: <IconShield />,
    title: "Secure by design",
    text: "Role-wise rights for every screen, audit logs on every change and a recovery bin for deleted records.",
  },
];

const STATS = [
  { value: "2-in-1", label: "ERP and HRMS, sold together or apart" },
  { value: "100%", label: "Balanced, double-entry books" },
  { value: "A4 · A5 · Thermal", label: "Print formats for every document" },
  { value: "Multi-branch", label: "Branches and warehouses, one set of books" },
];
