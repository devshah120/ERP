"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import StaffloomLogo from "@/components/ui/StaffloomLogo";
import {
  IconDashboard,
  IconBuilding,
  IconUsers,
  IconShield,
  IconList,
  IconSearch,
  IconPlus,
  IconUser,
  IconLogout,
  IconSidebar,
  IconMenu,
  IconArrowRight,
  IconKey,
} from "@/components/icons";
import { platformCan } from "@/lib/platform/permissions";
import { clickSave, topLayer } from "@/lib/shortcuts/saveTarget";
import { saFetch } from "./api";
import { ToastHost, Skeleton, StatusBadge } from "./ui";
import { initials } from "./format";

export interface Me {
  id: string;
  email: string;
  name: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
  isOwner: boolean;
  mfaEnabled: boolean;
  mfaSetupRequired: boolean;
  mustChangePassword: boolean;
  mfaRequiredByPolicy: boolean;
  recoveryCodesLeft: number;
  usesServerPassword: boolean;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
}

interface MeCtx {
  me: Me;
  can: (key: string) => boolean;
  reload: () => Promise<void>;
}
const MeContext = createContext<MeCtx | null>(null);

export function useMe(): MeCtx {
  const ctx = useContext(MeContext);
  if (!ctx) throw new Error("useMe outside the console shell");
  return ctx;
}

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  permission: string;
}

/** Only modules that work are listed: each new module adds its entry here. */
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Platform",
    items: [
      { href: "/superadmin/dashboard", label: "Overview", icon: <IconDashboard />, permission: "overview.view" },
      { href: "/superadmin/companies", label: "Organizations", icon: <IconBuilding />, permission: "orgs.view" },
    ],
  },
  {
    group: "Control",
    items: [
      { href: "/superadmin/administrators", label: "Administrators", icon: <IconUsers />, permission: "admins.view" },
      { href: "/superadmin/security", label: "Security", icon: <IconShield />, permission: "security.view" },
      { href: "/superadmin/audit-logs", label: "Audit logs", icon: <IconList />, permission: "audit.view" },
    ],
  },
];

/** Wraps every console page except sign-in with the session and the shell. */
export default function ConsoleFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/superadmin/login" || pathname === "/superadmin") return <ToastHost>{children}</ToastHost>;
  return (
    <ToastHost>
      <Session>{children}</Session>
    </ToastHost>
  );
}

function Session({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  const reload = useCallback(async () => {
    try {
      setMe(await saFetch<Me>("/api/superadmin/me"));
    } catch {
      // saFetch already sent a lapsed session to sign-in.
    }
  }, []);

  useEffect(() => {
    // Fetch-on-mount: reload() sets state after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  // A temporary password or required MFA setup: only the account page until done.
  useEffect(() => {
    if (me && (me.mustChangePassword || me.mfaSetupRequired) && pathname !== "/superadmin/account") router.replace("/superadmin/account");
  }, [me, pathname, router]);

  const value = useMemo<MeCtx | null>(() => (me ? { me, can: (k: string) => platformCan(me.permissions, me.isOwner, k), reload } : null), [me, reload]);

  if (!value) {
    return (
      <div className="pa">
        <div className="paShell">
          <aside className="paSide" />
          <div className="paMainCol">
            <div className="paTop" />
            <main className="paContent">
              <Skeleton w={220} h={28} />
              <div style={{ height: 16 }} />
              <Skeleton h={120} />
            </main>
          </div>
        </div>
      </div>
    );
  }
  return (
    <MeContext.Provider value={value}>
      <Chrome>{children}</Chrome>
    </MeContext.Provider>
  );
}

function Chrome({ children }: { children: ReactNode }) {
  const { me, can } = useMe();
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menu, setMenu] = useState<"profile" | "quick" | null>(null);
  const pending = me.mustChangePassword || me.mfaSetupRequired;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCollapsed(localStorage.getItem("pa.sidebar") === "collapsed");
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMobileOpen(false);
    setMenu(null);
  }, [pathname]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!pending) setPaletteOpen((o) => !o);
      }
      // The console sits outside the app's shortcut provider; Ctrl + S presses the open form's save button.
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!e.repeat) clickSave(topLayer() ?? document);
      }
      if (e.key === "Escape") setMenu(null);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pending]);

  function toggleCollapsed() {
    setCollapsed((c) => {
      localStorage.setItem("pa.sidebar", c ? "open" : "collapsed");
      return !c;
    });
  }

  async function signOut() {
    await fetch("/api/superadmin/logout", { method: "POST" }).catch(() => {});
    router.replace("/superadmin/login");
  }

  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(i.permission)) })).filter((g) => g.items.length);
  const active = groups
    .flatMap((g) => g.items)
    .filter((i) => pathname === i.href || pathname.startsWith(`${i.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const quick = [
    can("orgs.create") && { label: "New organization", href: "/superadmin/companies/new" },
    can("admins.manage") && { label: "Add administrator", href: "/superadmin/administrators?new=1" },
  ].filter(Boolean) as { label: string; href: string }[];

  return (
    <div className="pa">
      <a href="#pa-main" className="paSr">
        Skip to content
      </a>
      <div className="paShell" data-collapsed={collapsed} data-mobile-open={mobileOpen}>
        <aside className="paSide" aria-label="Console navigation">
          <div className="paSideBrand">
            <StaffloomLogo />
            <small>Console</small>
          </div>
          <nav className="paSideNav">
            {!pending &&
              groups.map((g) => (
                <div key={g.group}>
                  <div className="paSideGroup">{g.group}</div>
                  {g.items.map((i) => (
                    <Link key={i.href} href={i.href} className="paSideLink" aria-current={active === i.href ? "page" : undefined} title={collapsed ? i.label : undefined}>
                      {i.icon}
                      <span className="paSideLabel">{i.label}</span>
                    </Link>
                  ))}
                </div>
              ))}
          </nav>
          <div className="paSideFoot">
            <Link href="/superadmin/account" className="paSideLink" aria-current={pathname === "/superadmin/account" ? "page" : undefined} title={collapsed ? "My account" : undefined}>
              <IconKey />
              <span className="paSideLabel">My account</span>
            </Link>
            <button type="button" className="paSideLink paDesktopOnly" style={{ width: "100%", border: 0, background: "none", cursor: "pointer", font: "inherit" }} onClick={toggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
              <IconSidebar />
              <span className="paSideLabel">Collapse</span>
            </button>
          </div>
        </aside>

        <div className="paMainCol">
          <header className="paTop">
            <button type="button" className="paIconBtn paMobileOnly" aria-label="Open navigation" onClick={() => setMobileOpen((o) => !o)}>
              <IconMenu />
            </button>
            {!pending && (
              <button type="button" className="paSearchBtn" onClick={() => setPaletteOpen(true)} aria-label="Search and commands">
                <IconSearch style={{ width: 16, height: 16 }} />
                <span>Search organizations, admins, actions…</span>
                <kbd>Ctrl K</kbd>
              </button>
            )}
            <div className="paTopSpacer" />
            {!pending && quick.length > 0 && (
              <div className="paMenuWrap">
                <button type="button" className="paBtn paBtnSm" aria-haspopup="menu" aria-expanded={menu === "quick"} onClick={() => setMenu(menu === "quick" ? null : "quick")}>
                  <IconPlus /> <span className="paDesktopOnly">Create</span>
                </button>
                {menu === "quick" && (
                  <div className="paMenu" role="menu">
                    {quick.map((q) => (
                      <Link key={q.href} href={q.href} className="paMenuItem" role="menuitem">
                        <IconPlus /> {q.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="paMenuWrap">
              <button type="button" className="paIconBtn" style={{ width: "auto", padding: "0 4px", gap: 8, display: "flex" }} aria-haspopup="menu" aria-expanded={menu === "profile"} onClick={() => setMenu(menu === "profile" ? null : "profile")} aria-label="Account menu">
                <span className="paAvatar">{initials(me.name)}</span>
              </button>
              {menu === "profile" && (
                <div className="paMenu" role="menu">
                  <div className="paMenuHead">
                    <div style={{ fontWeight: 600 }}>{me.name}</div>
                    <div className="paCellSub">{me.email}</div>
                    <div style={{ marginTop: 6 }}>
                      <StatusBadge status="ACTIVE" label={me.roleName} />
                    </div>
                  </div>
                  <Link href="/superadmin/account" className="paMenuItem" role="menuitem">
                    <IconUser /> My account and security
                  </Link>
                  <button type="button" className="paMenuItem paMenuItemDanger" role="menuitem" onClick={signOut}>
                    <IconLogout /> Sign out
                  </button>
                </div>
              )}
            </div>
          </header>
          {menu && <div style={{ position: "fixed", inset: 0, zIndex: 15 }} onClick={() => setMenu(null)} />}
          <main id="pa-main" className="paContent" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
      {mobileOpen && <div className="paOverlay" style={{ zIndex: 25 }} onClick={() => setMobileOpen(false)} />}
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} nav={groups.flatMap((g) => g.items)} quick={quick} />}
    </div>
  );
}

// ── Command palette ─────────────────────────────────────────────────────────

interface SearchResult {
  organizations: { id: string; title: string; subtitle: string; status: string }[];
  administrators: { id: string; title: string; subtitle: string }[];
  audit: { id: string; title: string; subtitle: string }[];
}

interface Cmd {
  key: string;
  group: string;
  title: string;
  subtitle?: string;
  href: string;
  icon: ReactNode;
}

function CommandPalette({ onClose, nav, quick }: { onClose: () => void; nav: NavItem[]; quick: { label: string; href: string }[] }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResults(null);
      return;
    }
    let live = true;
    setSearching(true);
    const t = setTimeout(() => {
      saFetch<SearchResult>(`/api/superadmin/search?q=${encodeURIComponent(term)}`)
        .then((r) => live && setResults(r))
        .catch(() => live && setResults({ organizations: [], administrators: [], audit: [] }))
        .finally(() => live && setSearching(false));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  const items = useMemo<Cmd[]>(() => {
    const term = q.trim().toLowerCase();
    const match = (s: string) => !term || s.toLowerCase().includes(term);
    const out: Cmd[] = [];
    for (const a of quick) if (match(a.label)) out.push({ key: `q${a.href}`, group: "Actions", title: a.label, href: a.href, icon: <IconPlus /> });
    for (const n of nav) if (match(n.label)) out.push({ key: `n${n.href}`, group: "Go to", title: n.label, href: n.href, icon: n.icon });
    if (results) {
      for (const o of results.organizations) out.push({ key: `o${o.id}`, group: "Organizations", title: o.title, subtitle: o.subtitle, href: `/superadmin/companies/${o.id}`, icon: <IconBuilding /> });
      for (const a of results.administrators) out.push({ key: `a${a.id}`, group: "Administrators", title: a.title, subtitle: a.subtitle, href: `/superadmin/administrators?focus=${a.id}`, icon: <IconUser /> });
      for (const e of results.audit) out.push({ key: `l${e.id}`, group: "Audit log", title: e.title, subtitle: e.subtitle, href: `/superadmin/audit-logs?q=${encodeURIComponent(e.id)}`, icon: <IconList /> });
    }
    return out;
  }, [q, nav, quick, results]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIndex(0);
  }, [items.length]);

  function go(c: Cmd | undefined) {
    if (!c) return;
    onClose();
    router.push(c.href);
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(items[index]);
    } else if (e.key === "Escape") {
      onClose();
    }
  }

  let lastGroup = "";
  return (
    <>
      <div className="paOverlay" onClick={onClose} />
      <div className="paDialog paCmd" role="dialog" aria-modal="true" aria-label="Search and commands" onKeyDown={onKey}>
        <div className="paCmdInput">
          <IconSearch />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search organizations, owners, administrators, log entries…"
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls="pa-cmd-list"
            aria-activedescendant={items[index] ? `pa-cmd-${items[index].key}` : undefined}
          />
          {searching && <span className="paSpin" style={{ color: "var(--pa-text-3)" }} />}
        </div>
        <div className="paCmdList" id="pa-cmd-list" role="listbox">
          {items.length === 0 && <div className="paEmpty">{q.trim().length < 2 ? "Type at least two letters to search." : searching ? "Searching…" : "No matches."}</div>}
          {items.map((c, i) => {
            const head = c.group !== lastGroup ? <div className="paCmdGroup">{c.group}</div> : null;
            lastGroup = c.group;
            return (
              <div key={c.key}>
                {head}
                <button type="button" id={`pa-cmd-${c.key}`} role="option" aria-selected={i === index} className="paCmdItem" data-active={i === index} onMouseEnter={() => setIndex(i)} onClick={() => go(c)}>
                  {c.icon}
                  <span className="paListGrow">
                    <span className="paTruncate" style={{ display: "block" }}>{c.title}</span>
                    {c.subtitle && <span className="paCellSub paTruncate" style={{ display: "block" }}>{c.subtitle}</span>}
                  </span>
                  {i === index && <IconArrowRight />}
                </button>
              </div>
            );
          })}
        </div>
        <div className="paCmdFoot">
          <span>
            <span className="paKbd">↑</span> <span className="paKbd">↓</span> move
          </span>
          <span>
            <span className="paKbd">Enter</span> open
          </span>
          <span>
            <span className="paKbd">Esc</span> close
          </span>
        </div>
      </div>
    </>
  );
}
