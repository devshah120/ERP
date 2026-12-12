const nf = new Intl.NumberFormat("en-IN");

export function fmtNum(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : nf.format(n);
}

export function fmtDate(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

export function fmtDateTime(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtRelative(v: string | Date | null | undefined): string {
  if (!v) return "Never";
  const diff = Date.now() - new Date(v).getTime();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  const future = diff < 0;
  const say = (n: number, unit: string) => (future ? `in ${n} ${unit}${n === 1 ? "" : "s"}` : `${n} ${unit}${n === 1 ? "" : "s"} ago`);
  if (m < 1) return future ? "in a moment" : "just now";
  if (m < 60) return say(m, "minute");
  const h = Math.round(m / 60);
  if (h < 24) return say(h, "hour");
  const d = Math.round(h / 24);
  if (d < 31) return say(d, "day");
  return fmtDate(v);
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

/** "org.suspended" → "Org suspended". */
export function actionLabel(a: string): string {
  const s = a.replace(/[._-]+/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Today + n days as yyyy-mm-dd, for date inputs. */
export function ymd(d: Date | string): string {
  return new Date(d).toISOString().slice(0, 10);
}
