"use client";

import { useEffect, useRef, useState } from "react";
import { IconCalendar, IconChevronDown, IconChevronRight } from "@/components/icons";
import { MAX_RANGE_MONTHS, RANGE_PRESETS, monthName, monthNumber, presetRange, rangeLabel, type MonthRange, type RangePreset, type YearMonth } from "@/lib/hr/periodRange";

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const thisMonth = (): YearMonth => {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
};

/**
 * Report period: a "Select range" list of ready-made spans, and a field that
 * opens a month calendar where the first click picks From and the second To.
 */
export default function PeriodRangePicker({ value, preset, onChange }: { value: MonthRange; preset: RangePreset; onChange: (range: MonthRange, preset: RangePreset) => void }) {
  const [open, setOpen] = useState<"presets" | "calendar" | null>(null);
  const [year, setYear] = useState(value.to.year);
  /** First month clicked, while waiting for the second. */
  const [start, setStart] = useState<YearMonth | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  function openCalendar() {
    setYear(value.to.year);
    setStart(null);
    setOpen("calendar");
  }

  function choosePreset(key: RangePreset) {
    const range = presetRange(key, thisMonth());
    if (!range) {
      onChange(value, "custom");
      openCalendar();
      return;
    }
    onChange(range, key);
    setOpen(null);
  }

  function pick(m: YearMonth) {
    if (!start) {
      setStart(m);
      return;
    }
    // Either order works: the earlier month is From.
    const [from, to] = monthNumber(m) < monthNumber(start) ? [m, start] : [start, m];
    setStart(null);
    setOpen(null);
    onChange({ from, to }, "custom");
  }

  const shownFrom = start ?? value.from;
  const shownTo = start ?? value.to;

  return (
    <div className="periodRange noPrint" ref={root}>
      <button type="button" className="button buttonPrimary" aria-haspopup="menu" aria-expanded={open === "presets"} onClick={() => setOpen(open === "presets" ? null : "presets")}>
        {RANGE_PRESETS.find((p) => p.key === preset)?.label ?? "Select range"} <IconChevronDown />
      </button>
      <button type="button" className="periodRangeField" aria-haspopup="dialog" aria-expanded={open === "calendar"} aria-label="Report period" onClick={() => (open === "calendar" ? setOpen(null) : openCalendar())}>
        <span>{rangeLabel(value)}</span>
        <IconCalendar />
      </button>

      {open === "presets" && (
        <div className="periodRangeMenu" role="menu">
          {RANGE_PRESETS.map((p) => (
            <button key={p.key} type="button" role="menuitemradio" aria-checked={preset === p.key} onClick={() => choosePreset(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
      )}

      {open === "calendar" && (
        <div className="periodRangeCalendar" role="dialog" aria-label="Choose From and To months">
          <div className="periodRangeYear">
            <button type="button" aria-label="Previous year" onClick={() => setYear(year - 1)}>
              <IconChevronRight style={{ transform: "rotate(180deg)" }} />
            </button>
            <strong>{year}</strong>
            <button type="button" aria-label="Next year" onClick={() => setYear(year + 1)}>
              <IconChevronRight />
            </button>
          </div>
          <div className="periodRangeMonths">
            {SHORT.map((label, i) => {
              const m = { year, month: i + 1 };
              const n = monthNumber(m);
              const edge = n === monthNumber(shownFrom) || n === monthNumber(shownTo);
              const between = n > monthNumber(shownFrom) && n < monthNumber(shownTo);
              const tooFar = start !== null && Math.abs(n - monthNumber(start)) >= MAX_RANGE_MONTHS;
              return (
                <button key={label} type="button" disabled={tooFar} data-edge={edge || undefined} data-between={between || undefined} aria-pressed={edge || between} title={monthName(m)} onClick={() => pick(m)}>
                  {label}
                </button>
              );
            })}
          </div>
          <p>{start ? `From ${monthName(start)} — now choose the To month` : "Choose the From month, then the To month. Click the same month twice for one month."}</p>
        </div>
      )}
    </div>
  );
}
