"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { HELP_FLOWS } from "@/lib/hr/helpFlows";
import { useTour } from "@/lib/tour/TourProvider";
import { IconArrowRight, IconGlobe, IconSparkle } from "@/components/icons";

/**
 * Guided flows on the HR Settings hub: one tab per job (payroll setup, monthly
 * payroll, TDS, gratuity) with its screens in order. A step opens its screen;
 * "Play tour" walks through all of them. Linked as /hr/settings#flows.
 */
export default function GuidedFlows() {
  const { startFlowTour, canOpen } = useTour();
  const [active, setActive] = useState(HELP_FLOWS[0].key);
  const ref = useRef<HTMLElement>(null);
  const flow = HELP_FLOWS.find((f) => f.key === active) ?? HELP_FLOWS[0];

  // The section renders after the page loads, so the browser's own jump to #flows misses it.
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash.startsWith("#flows")) return;
    const key = hash.slice("#flows-".length);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the tab comes from the URL, read once after mount
    if (HELP_FLOWS.some((f) => f.key === key)) setActive(key);
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  return (
    <section id="flows" ref={ref} className="formSection guidedFlows" data-tour="guided-flows">
      <div className="formSectionHead">
        <div className="formSectionTitle">Guided flows</div>
        <div className="formSectionDesc">Each job, step by step. Click a step to open its screen, or play the tour to be walked through every screen.</div>
      </div>
      <div className="formSectionBody">
        <div className="flowTabs" role="tablist" aria-label="Guided flows">
          {HELP_FLOWS.map((f) => (
            <button key={f.key} type="button" role="tab" aria-selected={f.key === flow.key} onClick={() => setActive(f.key)}>
              <strong>{f.title}</strong>
              <span>{f.cadence}</span>
            </button>
          ))}
        </div>

        <div className="flowPanel" role="tabpanel" aria-label={flow.title}>
          <div className="flowPanelHead">
            <p>{flow.summary}</p>
            <button type="button" className="button buttonPrimary" onClick={() => startFlowTour(flow.key)}>
              <IconSparkle /> Play tour
            </button>
          </div>
          <ol className="flowTrack">
            {flow.steps.map((s, i) => {
              const inner = (
                <>
                  <span className="flowTrackNum">{i + 1}</span>
                  <strong>{s.label}</strong>
                  <span className="flowTrackDetail">{s.detail}</span>
                  {s.external && (
                    <em className="flowExternal">
                      <IconGlobe aria-hidden /> Partly outside the app
                    </em>
                  )}
                  {canOpen(s.href) && (
                    <span className="flowTrackGo">
                      Open <IconArrowRight />
                    </span>
                  )}
                </>
              );
              return (
                <li key={s.key + i}>
                  {canOpen(s.href) ? (
                    <Link href={s.href} className="flowTrackCard">
                      {inner}
                    </Link>
                  ) : (
                    <div className="flowTrackCard" data-locked>
                      {inner}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
