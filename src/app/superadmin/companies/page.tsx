"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { IconPlus, IconDownload, IconSearch, IconFilter, IconClose, IconBuilding } from "@/components/icons";
import { saFetch, qs } from "../_components/api";
import { useMe } from "../_components/Shell";
import { PageHead, Card, StatusBadge, ProductTags, OrgMark, Badge, Pager, SkeletonRows, Empty, ErrorState, Dialog, Field, useLoad, useDebounced } from "../_components/ui";
import { fmtNum, fmtDate, fmtRelative } from "../_components/format";

interface Org {
  id: string;
  legalName: string;
  tradeName: string;
  domain: string;
  logoUrl: string | null;
  email: string;
  country: string;
  state: string;
  city: string;
  status: string;
  products: string[];
  plan: string | null;
  maxEmployees: number | null;
  subscriptionEndsAt: string | null;
  expired: boolean;
  daysLeft: number | null;
  createdAt: string;
  ownerName: string | null;
  ownerEmail: string;
  ownerPhone: string | null;
  userCount: number;
  employeeCount: number;
  lastActivityAt: string | null;
  tags: string[];
}

interface ListResult {
  items: Org[];
  total: number;
  page: number;
  limit: number;
  counts: Record<string, number>;
  facets: { plans: string[]; countries: string[]; tags: string[] };
}

const FILTER_KEYS = ["q", "status", "lifecycle", "product", "plan", "country", "tag", "registeredFrom", "registeredTo", "renewalFrom", "renewalTo", "sort", "page"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;
const ADVANCED: (keyof Filters)[] = ["product", "plan", "country", "tag", "registeredFrom", "registeredTo", "renewalFrom", "renewalTo"];

export default function CompaniesPage() {
  return (
    <Suspense>
      <Companies />
    </Suspense>
  );
}

function Companies() {
  const { can } = useMe();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const filters: Filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, sp.get(k) ?? ""]).filter(([, v]) => v));
  const [search, setSearch] = useState(filters.q ?? "");
  const debounced = useDebounced(search, 300);
  const [moreOpen, setMoreOpen] = useState(false);

  function setFilters(patch: Filters) {
    const next = { ...filters, ...patch };
    if (!("page" in patch)) delete next.page;
    router.replace(`${pathname}${qs(next)}`, { scroll: false });
  }

  useEffect(() => {
    if ((filters.q ?? "") !== debounced) setFilters({ q: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const key = sp.toString();
  const { data, error, loading, reload } = useLoad(() => saFetch<ListResult>(`/api/superadmin/companies?${key}`), [key]);
  const c = data?.counts;
  const advancedCount = ADVANCED.filter((k) => filters[k]).length;
  const exportParams = { ...filters };
  delete exportParams.page;

  return (
    <>
      <PageHead
        title="Organizations"
        description="Every workspace on the platform, with its products, plan and usage."
        actions={
          <>
            {can("orgs.export") && (
              <a className="paBtn" href={`/api/superadmin/companies/export${qs(exportParams)}`} download>
                <IconDownload /> Export CSV
              </a>
            )}
            {can("orgs.create") && (
              <Link href="/superadmin/companies/new" className="paBtn paBtnPrimary">
                <IconPlus /> New organization
              </Link>
            )}
          </>
        }
      />

      <Card flush>
        <div className="paToolbar">
          <div className="paSearchField">
            <IconSearch />
            <input className="paInput" type="search" placeholder="Name, owner, email, GSTIN or ID" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search organizations" />
          </div>
          <div className="paChips" role="group" aria-label="Status">
            <Chip on={!filters.status && !filters.lifecycle} onClick={() => setFilters({ status: "", lifecycle: "" })} label="All" n={c?.total} />
            <Chip on={filters.status === "ACTIVE"} onClick={() => setFilters({ status: filters.status === "ACTIVE" ? "" : "ACTIVE" })} label="Active" n={c?.active} />
            <Chip on={filters.status === "PENDING_VERIFICATION"} onClick={() => setFilters({ status: filters.status === "PENDING_VERIFICATION" ? "" : "PENDING_VERIFICATION" })} label="Pending" n={c?.pending} />
            <Chip on={filters.status === "SUSPENDED"} onClick={() => setFilters({ status: filters.status === "SUSPENDED" ? "" : "SUSPENDED" })} label="Suspended" n={c?.suspended} />
            <Chip on={filters.lifecycle === "trial"} onClick={() => setFilters({ lifecycle: filters.lifecycle === "trial" ? "" : "trial" })} label="Trial" n={c?.trial} />
            <Chip on={filters.lifecycle === "expiring"} onClick={() => setFilters({ lifecycle: filters.lifecycle === "expiring" ? "" : "expiring" })} label="Expiring" n={c?.expiring} />
            <Chip on={filters.lifecycle === "expired"} onClick={() => setFilters({ lifecycle: filters.lifecycle === "expired" ? "" : "expired" })} label="Expired" n={c?.expired} />
          </div>
          <div className="paTopSpacer" />
          <select className="paSelect" style={{ width: "auto" }} value={filters.sort ?? "newest"} onChange={(e) => setFilters({ sort: e.target.value })} aria-label="Sort">
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Name A–Z</option>
            <option value="renewal">Renewal date</option>
          </select>
          <button type="button" className="paBtn" onClick={() => setMoreOpen(true)}>
            <IconFilter /> Filters{advancedCount > 0 && <Badge kind="info" plain>{advancedCount}</Badge>}
          </button>
        </div>
        {advancedCount > 0 && (
          <div className="paToolbar" style={{ paddingTop: 8, paddingBottom: 8 }}>
            {ADVANCED.filter((k) => filters[k]).map((k) => (
              <button key={k} type="button" className="paChip" onClick={() => setFilters({ [k]: "" })} aria-label={`Remove filter ${k}`}>
                {LABELS[k]}: {k === "product" ? PRODUCT_FILTERS[filters[k]!] ?? filters[k] : filters[k]} <IconClose style={{ width: 12, height: 12 }} />
              </button>
            ))}
            <button type="button" className="paBtn paBtnGhost paBtnSm" onClick={() => setFilters(Object.fromEntries(ADVANCED.map((k) => [k, ""])))}>
              Clear all
            </button>
          </div>
        )}

        <div className="paTableWrap">
          <table className="paTable">
            <thead>
              <tr>
                <th>Organization</th>
                <th>Owner</th>
                <th>Location</th>
                <th>Products</th>
                <th>Plan</th>
                <th>Status</th>
                <th>Registered</th>
                <th>Subscription ends</th>
                <th className="r">Users</th>
                <th className="r">Employees</th>
                <th>Last activity</th>
              </tr>
            </thead>
            {loading && !data ? (
              <SkeletonRows rows={8} cols={11} />
            ) : (
              <tbody style={{ opacity: loading ? 0.6 : 1, transition: "opacity 150ms" }}>
                {data?.items.map((o) => (
                  <tr key={o.id} data-href onClick={(e) => { if (!(e.target as HTMLElement).closest("a")) router.push(`/superadmin/companies/${o.id}`); }}>
                    <td>
                      <div className="paCellMain">
                        <OrgMark name={o.legalName} logoUrl={o.logoUrl} />
                        <div style={{ minWidth: 0 }}>
                          <Link href={`/superadmin/companies/${o.id}`} className="paCellTitle">
                            {o.legalName}
                          </Link>
                          <div className="paCellSub paMono" title="Organization ID">
                            {o.id}
                          </div>
                          {o.tags.length > 0 && (
                            <div className="paTags" style={{ marginTop: 4 }}>
                              {o.tags.map((t) => (
                                <span key={t} className="paTag">{t}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <div>{o.ownerName ?? "—"}</div>
                      <div className="paCellSub">{o.ownerEmail}</div>
                      {o.ownerPhone && <div className="paCellSub">{o.ownerPhone}</div>}
                    </td>
                    <td>
                      <div>{[o.city, o.state].filter(Boolean).join(", ") || "—"}</div>
                      <div className="paCellSub">{o.country}</div>
                    </td>
                    <td>
                      <ProductTags products={o.products} />
                    </td>
                    <td>{o.plan ?? "—"}</td>
                    <td>
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="num">{fmtDate(o.createdAt)}</td>
                    <td>
                      {o.subscriptionEndsAt ? (
                        <>
                          <div className="num">{fmtDate(o.subscriptionEndsAt)}</div>
                          {o.expired ? <Badge kind="bad" plain>Expired</Badge> : o.daysLeft !== null && o.daysLeft <= 30 ? <Badge kind="warn" plain>{o.daysLeft} days left</Badge> : null}
                        </>
                      ) : (
                        <span className="paMuted">No expiry</span>
                      )}
                    </td>
                    <td className="r">{fmtNum(o.userCount)}</td>
                    <td className="r">
                      {fmtNum(o.employeeCount)}
                      {o.maxEmployees !== null && <span className="paMuted"> / {fmtNum(o.maxEmployees)}</span>}
                    </td>
                    <td className="paCellSub" title={o.lastActivityAt ? new Date(o.lastActivityAt).toLocaleString() : undefined}>
                      {fmtRelative(o.lastActivityAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
        {error && <ErrorState message={error} onRetry={reload} />}
        {data && data.items.length === 0 && !error && (
          <Empty
            icon={<IconBuilding />}
            title={Object.keys(filters).length ? "No organizations match these filters" : "No organizations yet"}
            action={
              Object.keys(filters).length ? (
                <button type="button" className="paBtn paBtnSm" onClick={() => { setSearch(""); router.replace(pathname); }}>
                  Clear filters
                </button>
              ) : can("orgs.create") ? (
                <Link href="/superadmin/companies/new" className="paBtn paBtnPrimary paBtnSm">
                  <IconPlus /> New organization
                </Link>
              ) : undefined
            }
          />
        )}
        {data && data.total > 0 && <Pager page={data.page} limit={data.limit} total={data.total} onPage={(p) => setFilters({ page: String(p) })} />}
      </Card>

      {moreOpen && <MoreFilters filters={filters} facets={data?.facets} onApply={(f) => { setFilters(f); setMoreOpen(false); }} onClose={() => setMoreOpen(false)} />}
    </>
  );
}

const LABELS: Record<string, string> = {
  product: "Products",
  plan: "Plan",
  country: "Country",
  tag: "Tag",
  registeredFrom: "Registered from",
  registeredTo: "Registered to",
  renewalFrom: "Renews from",
  renewalTo: "Renews to",
};

const PRODUCT_FILTERS: Record<string, string> = {
  ANY_ERP: "Has ERP",
  ANY_HRMS: "Has HRMS",
  ERP: "ERP only",
  HRMS: "HRMS only",
  BOTH: "ERP + HRMS",
};

function Chip({ on, onClick, label, n }: { on: boolean; onClick: () => void; label: string; n?: number }) {
  return (
    <button type="button" className="paChip" aria-pressed={on} onClick={onClick}>
      {label}
      {n !== undefined && <span className="num">{fmtNum(n)}</span>}
    </button>
  );
}

function MoreFilters({ filters, facets, onApply, onClose }: { filters: Filters; facets?: ListResult["facets"]; onApply: (f: Filters) => void; onClose: () => void }) {
  const [f, setF] = useState<Filters>(Object.fromEntries(ADVANCED.map((k) => [k, filters[k] ?? ""])));
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Dialog
      drawer
      width={440}
      title="Filters"
      description="Narrow the list. Filters also apply to the CSV export."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="paBtn" onClick={() => setF(Object.fromEntries(ADVANCED.map((k) => [k, ""])))}>
            Reset
          </button>
          <button type="button" className="paBtn paBtnPrimary" onClick={() => onApply(f)} data-save>
            Apply filters
          </button>
        </>
      }
    >
      <div className="paStack">
        <Field label="Products">
          <select className="paSelect" value={f.product} onChange={set("product")}>
            <option value="">Any</option>
            {Object.entries(PRODUCT_FILTERS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </Field>
        <Field label="Plan">
          <select className="paSelect" value={f.plan} onChange={set("plan")}>
            <option value="">Any</option>
            {facets?.plans.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="Country">
          <select className="paSelect" value={f.country} onChange={set("country")}>
            <option value="">Any</option>
            {facets?.countries.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="Tag" help={facets && facets.tags.length === 0 ? "No organization has a tag yet." : undefined}>
          <select className="paSelect" value={f.tag} onChange={set("tag")} disabled={!facets?.tags.length}>
            <option value="">Any</option>
            {facets?.tags.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </Field>
        <div className="paFormGrid">
          <Field label="Registered from">
            <input type="date" className="paInput" value={f.registeredFrom} onChange={set("registeredFrom")} />
          </Field>
          <Field label="to">
            <input type="date" className="paInput" value={f.registeredTo} onChange={set("registeredTo")} />
          </Field>
          <Field label="Renews from">
            <input type="date" className="paInput" value={f.renewalFrom} onChange={set("renewalFrom")} />
          </Field>
          <Field label="to">
            <input type="date" className="paInput" value={f.renewalTo} onChange={set("renewalTo")} />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
