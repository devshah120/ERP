"use client";

import { useMemo, useState, type ComponentType, type ReactNode, type SVGProps } from "react";
import Link from "next/link";
import SearchBox from "@/components/ui/SearchBox";
import { EmptyState } from "@/components/ui/States";
import { IconInfo, IconPin } from "@/components/icons";
import { usePinned } from "@/lib/ui/usePinned";

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

/** One screen the hub links to. `tab` puts it under that tab inside its group; without one it is only under "All". */
export type HubCard = { href: string; title: string; description: string; tab?: string };
export type HubGroup = { key: string; label: string; icon: IconType; cards: HubCard[] };

const PINNED = "__pinned";
const ALL = "All";

type Placed = HubCard & { group: HubGroup };

/**
 * A hub page (HR Reports, HR Settings): search and the groups on the left,
 * the chosen group's screens on the right under tabs. Any screen can be pinned;
 * pinned screens get their own "Pinned" group, shown first, and lead their group.
 */
export default function CatalogHub({
  scope,
  groups,
  navLabel,
  searchPlaceholder,
  tip,
  noun,
}: {
  /** Where the pins are kept, e.g. "hr-reports". */
  scope: string;
  /** Only the groups and screens the user may open. */
  groups: HubGroup[];
  navLabel: string;
  searchPlaceholder: string;
  tip: ReactNode;
  /** "report" or "setting", for the empty states. */
  noun: string;
}) {
  const { pinned, isPinned, toggle } = usePinned(scope);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [tab, setTab] = useState(ALL);

  const all = useMemo(() => groups.flatMap((g) => g.cards.map((c): Placed => ({ ...c, group: g }))), [groups]);
  const pinnedCards = useMemo(() => pinned.flatMap((href) => all.filter((c) => c.href === href).slice(0, 1)), [pinned, all]);

  // Until the user picks a group: their pins if they have any, else the first group.
  const selected = chosen ?? (pinnedCards.length > 0 ? PINNED : groups[0]?.key ?? PINNED);
  const q = query.trim().toLowerCase();

  // What the right side shows, and what each card's tab is in that view.
  let cards: Placed[];
  let tabOf: (c: Placed) => string | undefined;
  if (q) {
    cards = all.filter((c) => `${c.title} ${c.description} ${c.group.label}`.toLowerCase().includes(q));
    tabOf = (c) => c.group.label;
  } else if (selected === PINNED) {
    cards = pinnedCards;
    tabOf = (c) => c.group.label;
  } else {
    const group = all.filter((c) => c.group.key === selected);
    cards = [...group.filter((c) => isPinned(c.href)), ...group.filter((c) => !isPinned(c.href))];
    tabOf = (c) => c.tab;
  }
  const tabs = [ALL, ...new Set(cards.map(tabOf).filter((t): t is string => Boolean(t)))];
  const activeTab = tabs.includes(tab) ? tab : ALL;
  const shown = activeTab === ALL ? cards : cards.filter((c) => tabOf(c) === activeTab);

  function choose(key: string) {
    setChosen(key);
    setTab(ALL);
    setQuery("");
  }

  return (
    <div className="hub">
      <aside className="hubSide">
        <SearchBox value={query} onChange={(v) => (setQuery(v), setTab(ALL))} placeholder={searchPlaceholder} width="100%" />

        <nav className="hubNav" aria-label={navLabel}>
          <HubNavItem icon={IconPin} label="Pinned" count={pinnedCards.length} current={!q && selected === PINNED} onClick={() => choose(PINNED)} />
          {groups.map((g) => (
            <HubNavItem key={g.key} icon={g.icon} label={g.label} count={g.cards.length} current={!q && selected === g.key} onClick={() => choose(g.key)} />
          ))}
        </nav>

        <div className="hubTip">
          <div className="hubTipTitle">
            <IconInfo /> Tip
          </div>
          <div className="hubTipText">{tip}</div>
        </div>
      </aside>

      <section className="hubMain" aria-label={q ? "Search results" : selected === PINNED ? "Pinned" : groups.find((g) => g.key === selected)?.label}>
        <div className="tabBar hubTabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} type="button" role="tab" className="tabBarItem" aria-selected={activeTab === t} onClick={() => setTab(t)}>
              {t}
              <span className="hubTabCount">{t === ALL ? cards.length : cards.filter((c) => tabOf(c) === t).length}</span>
            </button>
          ))}
        </div>

        {shown.length === 0 ? (
          q ? (
            <EmptyState title={`No ${noun} matches`} description="Try another word, or clear the search." />
          ) : (
            <EmptyState title="Nothing pinned yet" description={`Press the pin on any ${noun} to keep it here, ready to open.`} />
          )
        ) : (
          <div className="hubCards">
            {shown.map((c) => {
              const on = isPinned(c.href);
              return (
                <div key={c.href} className="hubCard" data-pinned={on || undefined}>
                  <Link href={c.href} className="hubCardLink">
                    <span className="hubIconTile" aria-hidden>
                      <c.group.icon />
                    </span>
                    <span className="hubCardBody">
                      <span className="hubCardTitle">{c.title}</span>
                      <span className="hubCardDesc">{c.description}</span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    className="hubPin"
                    aria-pressed={on}
                    aria-label={on ? `Unpin ${c.title}` : `Pin ${c.title}`}
                    title={on ? "Unpin" : "Pin to the top"}
                    onClick={() => toggle(c.href)}
                  >
                    <IconPin />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function HubNavItem({ icon: Icon, label, count, current, onClick }: { icon: IconType; label: string; count: number; current: boolean; onClick: () => void }) {
  return (
    <button type="button" className="hubNavItem" aria-current={current} onClick={onClick}>
      <span className="hubIconTile" aria-hidden>
        <Icon />
      </span>
      <span className="hubNavLabel">{label}</span>
      <span className="hubNavCount">{count}</span>
    </button>
  );
}
