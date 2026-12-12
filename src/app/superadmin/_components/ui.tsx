"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { IconAlertCircle, IconCheckCircle, IconClose, IconChevronLeft, IconChevronRight, IconInbox, IconRefresh } from "@/components/icons";

// ── Toasts ──────────────────────────────────────────────────────────────────

interface ToastItem {
  id: number;
  kind: "success" | "error";
  text: string;
}
const ToastCtx = createContext<(kind: ToastItem["kind"], text: string) => void>(() => {});

export function ToastHost({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((kind: ToastItem["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), kind === "error" ? 6000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="paToasts" aria-live="polite" role="status">
        {items.map((t) => (
          <div key={t.id} className="paToast" data-kind={t.kind}>
            {t.kind === "error" ? <IconAlertCircle style={{ color: "var(--pa-bad)" }} /> : <IconCheckCircle style={{ color: "var(--pa-ok)" }} />}
            <span style={{ flex: 1 }}>{t.text}</span>
            <button type="button" className="paIconBtn" style={{ width: 24, height: 24 }} aria-label="Dismiss" onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}>
              <IconClose />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastCtx);
  return { success: (t: string) => push("success", t), error: (t: string) => push("error", t) };
}

// ── Dialogs ─────────────────────────────────────────────────────────────────

function useDialogKeys(onClose: () => void, enabled: boolean, ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!enabled) return;
    const prev = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const first = node?.querySelector<HTMLElement>("[data-autofocus], input:not([type=hidden]), select, textarea, button");
    first?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && node) {
        const f = [...node.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])")];
        if (f.length === 0) return;
        const a = f[0];
        const z = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          z.focus();
        } else if (!e.shiftKey && document.activeElement === z) {
          e.preventDefault();
          a.focus();
        }
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [enabled, onClose, ref]);
}

export function Dialog({
  title,
  description,
  children,
  footer,
  onClose,
  width,
  drawer = false,
  busy = false,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: number;
  drawer?: boolean;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  useDialogKeys(close, true, ref);
  return (
    <>
      <div className="paOverlay" onClick={close} />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} className={drawer ? "paDrawer" : "paDialog"} style={width ? ({ "--w": `${width}px` } as React.CSSProperties) : undefined}>
        <div className="paDialogHead">
          <div>
            <h2 id={id}>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <button type="button" className="paIconBtn" aria-label="Close" onClick={close} disabled={busy}>
            <IconClose />
          </button>
        </div>
        {children && <div className="paDialogBody">{children}</div>}
        {footer && <div className="paDialogFoot">{footer}</div>}
      </div>
    </>
  );
}

/** Confirmation for destructive or significant actions. Optional typed confirmation and reason. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  danger = false,
  requireText,
  reasonLabel,
  reasonRequired = false,
  onConfirm,
  onClose,
}: {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** The person types this exactly before the button enables. */
  requireText?: string;
  reasonLabel?: string;
  reasonRequired?: boolean;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = (!requireText || typed.trim() === requireText) && (!reasonRequired || reason.trim().length > 0);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={title}
      description={description}
      onClose={onClose}
      busy={busy}
      width={480}
      footer={
        <>
          <button type="button" className="paBtn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={`paBtn ${danger ? "paBtnDanger" : "paBtnPrimary"}`} onClick={go} disabled={!ready || busy}>
            {busy && <span className="paSpin" />} {confirmLabel}
          </button>
        </>
      }
    >
      <div className="paStack" style={{ gap: 12 }}>
        {reasonLabel && (
          <Field label={reasonLabel} required={reasonRequired}>
            <textarea className="paTextarea" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} data-autofocus />
          </Field>
        )}
        {requireText && (
          <Field label={<>Type <strong>{requireText}</strong> to confirm</>}>
            <input className="paInput" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </Field>
        )}
        {error && <Alert kind="bad">{error}</Alert>}
      </div>
    </Dialog>
  );
}

// ── Form bits ───────────────────────────────────────────────────────────────

export function Field({
  label,
  help,
  error,
  required,
  children,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`paField ${className ?? ""}`}>
      <label>
        {label}
        {required && <span style={{ color: "var(--pa-bad)" }}> *</span>}
      </label>
      {children}
      {error ? (
        <span className="paError" role="alert">
          {error}
        </span>
      ) : (
        help && <span className="paHelp">{help}</span>
      )}
    </div>
  );
}

export function Alert({ kind = "info", children }: { kind?: "info" | "warn" | "bad"; children: ReactNode }) {
  return (
    <div className={`paAlert ${kind === "warn" ? "paAlertWarn" : kind === "bad" ? "paAlertBad" : "paAlertInfo"}`} role={kind === "bad" ? "alert" : undefined}>
      <IconAlertCircle />
      <div>{children}</div>
    </div>
  );
}

// ── Page furniture ──────────────────────────────────────────────────────────

export function PageHead({
  title,
  description,
  crumbs,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  crumbs?: { href?: string; label: string }[];
  actions?: ReactNode;
}) {
  return (
    <>
      {crumbs && crumbs.length > 0 && (
        <nav className="paCrumbs" aria-label="Breadcrumb">
          {crumbs.map((c, i) => (
            <span key={i} className="paRow" style={{ gap: 6 }}>
              {i > 0 && <IconChevronRight style={{ width: 14, height: 14 }} />}
              {c.href ? <Link href={c.href}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}
            </span>
          ))}
        </nav>
      )}
      <div className="paHead">
        <div>
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="paHeadActions">{actions}</div>}
      </div>
    </>
  );
}

export function Card({ title, description, actions, children, bodyClass, flush = false }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; bodyClass?: string; flush?: boolean }) {
  return (
    <section className="paCard">
      {title && (
        <header className="paCardHead">
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="paRow">{actions}</div>}
        </header>
      )}
      {flush ? children : <div className={`paCardBody ${bodyClass ?? ""}`}>{children}</div>}
    </section>
  );
}

const STATUS: Record<string, { label: string; cls: string }> = {
  ACTIVE: { label: "Active", cls: "paBadgeOk" },
  SUSPENDED: { label: "Suspended", cls: "paBadgeBad" },
  PENDING_VERIFICATION: { label: "Pending verification", cls: "paBadgeWarn" },
  DISABLED: { label: "Disabled", cls: "" },
  LOCKED: { label: "Locked", cls: "paBadgeBad" },
  EXPIRED: { label: "Expired", cls: "paBadgeBad" },
  TRIAL: { label: "Trial", cls: "paBadgeInfo" },
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = STATUS[status] ?? { label: status, cls: "" };
  return <span className={`paBadge ${s.cls}`}>{label ?? s.label}</span>;
}

export function Badge({ kind, children, plain }: { kind?: "ok" | "warn" | "bad" | "info"; children: ReactNode; plain?: boolean }) {
  const cls = kind === "ok" ? "paBadgeOk" : kind === "warn" ? "paBadgeWarn" : kind === "bad" ? "paBadgeBad" : kind === "info" ? "paBadgeInfo" : "";
  return <span className={`paBadge ${cls} ${plain ? "paBadgePlain" : ""}`}>{children}</span>;
}

export function ProductTags({ products }: { products: string[] }) {
  return (
    <span className="paTags">
      {products.map((p) => (
        <span key={p} className="paTag">
          {p}
        </span>
      ))}
    </span>
  );
}

export function OrgMark({ name, logoUrl, large }: { name: string; logoUrl?: string | null; large?: boolean }) {
  const [broken, setBroken] = useState(false);
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  return (
    <span className={`paOrgMark ${large ? "paOrgMarkLg" : ""}`} aria-hidden="true">
      {/* The workspace's own logo is served only to that workspace's users, so it usually can't load here; letters show instead. */}
      {logoUrl && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt="" onError={() => setBroken(true)} />
      ) : (
        letters || "?"
      )}
    </span>
  );
}

// ── States ──────────────────────────────────────────────────────────────────

export function Skeleton({ w = "100%", h = 14, style }: { w?: number | string; h?: number; style?: React.CSSProperties }) {
  return <span className="paSkel" style={{ width: w, height: h, ...style }} />;
}

export function SkeletonRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <tbody aria-busy="true">
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r}>
          {Array.from({ length: cols }, (_, c) => (
            <td key={c}>
              <Skeleton w={c === 0 ? "70%" : "50%"} />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

export function Empty({ title, children, icon, action }: { title: string; children?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="paEmpty">
      {icon ?? <IconInbox />}
      <strong>{title}</strong>
      {children && <span>{children}</span>}
      {action && <div style={{ marginTop: 8 }}>{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="paEmpty" role="alert">
      <IconAlertCircle style={{ color: "var(--pa-bad)" }} />
      <strong>Couldn&apos;t load this</strong>
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="paBtn paBtnSm" style={{ marginTop: 8 }} onClick={onRetry}>
          <IconRefresh /> Try again
        </button>
      )}
    </div>
  );
}

export function Pager({ page, limit, total, onPage }: { page: number; limit: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const from = total === 0 ? 0 : (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  return (
    <div className="paPager">
      <span className="num">
        {from}–{to} of {total.toLocaleString("en-IN")}
      </span>
      <div className="paRow">
        <button type="button" className="paBtn paBtnSm" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
          <IconChevronLeft />
        </button>
        <span className="num">
          Page {page} of {pages}
        </span>
        <button type="button" className="paBtn paBtnSm" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page">
          <IconChevronRight />
        </button>
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div className="paTabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" className="paTab" aria-selected={value === t.key} onClick={() => onChange(t.key)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Segment<T extends string>({ options, value, onChange, label }: { options: { key: T; label: string }[]; value: T; onChange: (k: T) => void; label: string }) {
  return (
    <div className="paSegment" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={value === o.key} onClick={() => onChange(o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Loads JSON for a screen with loading / error / reload. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [tick, setTick] = useState(0);
  // Loading and error belong to one request key, so a new request needs no reset inside the effect.
  const key = JSON.stringify([...deps, tick]);
  const [done, setDone] = useState<{ key: string; error: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    load()
      .then((d) => {
        if (!live) return;
        setData(d);
        setDone({ key, error: null });
      })
      .catch((e) => live && setDone({ key, error: e instanceof Error ? e.message : "Failed to load" }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const current = done?.key === key ? done : null;
  return { data, error: current?.error ?? null, loading: !current, reload: () => setTick((t) => t + 1), setData };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
