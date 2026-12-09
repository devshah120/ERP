"use client";

import { useId, useMemo, useRef, useState } from "react";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import { useEscapeHandler } from "@/lib/shortcuts/ShortcutProvider";
import type { ReferenceOption } from "./LinesEditor";

/**
 * Picks several records of a master, e.g. every contractor a worker works under: a dropdown whose list has
 * a checkbox per record and stays open while you tick. Long lists get a search box. The field shows what is
 * ticked ("A, B" or "3 selected") so a long list never takes over the form.
 */
export default function MultiReferenceField({
  id,
  value,
  options,
  onChange,
  invalid,
}: {
  id: string;
  value: string[];
  options: ReferenceOption[];
  onChange: (next: string[]) => void;
  invalid?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [filter, setFilter] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const open = Boolean(anchor);
  const picked = useMemo(() => new Set(value), [value]);
  const searchable = options.length > 8;

  const close = () => {
    setAnchor(null);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };
  useEscapeHandler(close, open);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q) || (o.detail ?? "").toLowerCase().includes(q)) : options;
  }, [options, filter]);

  function toggle(v: string) {
    onChange(picked.has(v) ? value.filter((x) => x !== v) : [...value, v]);
  }

  if (options.length === 0) {
    return (
      <div id={id} className="multiRef multiRefEmpty" data-invalid={invalid || undefined}>
        Nothing to choose yet. Add records first.
      </div>
    );
  }

  const names = options.filter((o) => picked.has(o.value)).map((o) => o.label);
  const summary = names.length === 0 ? "" : names.length <= 2 ? names.join(", ") : `${names.length} selected`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        className="select selectTrigger"
        role="combobox"
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={invalid ? true : undefined}
        data-placeholder={names.length === 0 ? true : undefined}
        title={names.join(", ") || undefined}
        onClick={(e) => {
          if (open) return close();
          setFilter("");
          setAnchor(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
            e.preventDefault();
            setFilter("");
            setAnchor(e.currentTarget);
          }
        }}
      >
        <span className="selectTriggerText">{summary || "Select…"}</span>
      </button>
      <Menu
        anchorEl={anchor}
        open={open}
        onClose={close}
        autoFocus={!searchable}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        slotProps={{
          paper: {
            elevation: 4,
            sx: { mt: 0.5, minWidth: anchor ? anchor.offsetWidth : 220, maxWidth: "min(28rem, calc(100vw - 16px))", maxHeight: { xs: "60vh", sm: "22rem" }, borderRadius: 2, border: "1px solid", borderColor: "divider" },
          },
          list: { id: listId, "aria-label": "Choose one or more", role: "listbox", "aria-multiselectable": true, sx: { py: 0.5 } },
        }}
      >
        {searchable && (
          <li className="filterDropdownSearch" onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}>
            <input className="input" autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search…" aria-label="Search the list" />
          </li>
        )}
        <li className="multiRefBar" style={{ listStyle: "none", padding: "0.25rem 0.75rem" }}>
          <span className="hint">{value.length} selected</span>
          {value.length > 0 && (
            <button type="button" className="button buttonGhost buttonSm" onClick={() => onChange([])}>
              Clear
            </button>
          )}
        </li>
        {shown.length === 0 && (
          <MenuItem disabled sx={{ fontSize: "0.875rem" }}>
            No matches
          </MenuItem>
        )}
        {shown.map((o) => (
          <MenuItem key={o.value} role="option" aria-selected={picked.has(o.value)} onClick={() => toggle(o.value)} sx={{ fontSize: "0.875rem", py: 0.75, px: 1.5, gap: 1.25, whiteSpace: "normal", minHeight: { xs: 44, sm: 34 } }}>
            <input type="checkbox" checked={picked.has(o.value)} readOnly tabIndex={-1} style={{ pointerEvents: "none" }} aria-hidden />
            <span>
              {o.label}
              {o.detail && <span className="hint"> · {o.detail}</span>}
            </span>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
