"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Drawer from "@mui/material/Drawer";
import { PAYROLL_HELP } from "@/lib/hr/payrollHelp";
import { flowsForTopic } from "@/lib/hr/helpFlows";
import { useTour } from "@/lib/tour/TourProvider";
import { useEscapeHandler } from "@/lib/shortcuts/ShortcutProvider";
import { IconHelp, IconClose, IconCheck, IconArrowRight, IconSparkle, IconGlobe } from "@/components/icons";

const seenKey = (topic: string) => `nexora.help.seen.${topic}`;

/**
 * The ? next to a screen's title (<PageHeader help="topic">). Opens a side
 * drawer with what the screen is for, the steps, a worked example, tips, and
 * the guided flows the screen is a step of, each playable as a tour. A dot
 * marks the button until the user has opened that screen's help once.
 */
export default function HelpButton({ topic }: { topic: string }) {
  const help = PAYROLL_HELP[topic];
  const flows = flowsForTopic(topic);
  const { startFlowTour, startAppTour, canOpen } = useTour();
  const [open, setOpen] = useState(false);
  const [unseen, setUnseen] = useState(false);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the remembered choice lives in the browser only
      setUnseen(window.localStorage.getItem(seenKey(topic)) !== "1");
    } catch {
      /* private mode: no dot */
    }
  }, [topic]);

  useEscapeHandler(() => setOpen(false), open);

  if (!help && flows.length === 0) return null;
  const title = help?.title ?? flows[0].flow.steps[flows[0].index].label;

  function openDrawer() {
    setOpen(true);
    if (unseen) {
      setUnseen(false);
      try {
        window.localStorage.setItem(seenKey(topic), "1");
      } catch {
        /* ignore */
      }
    }
  }

  function playFlow(key: string) {
    setOpen(false);
    startFlowTour(key);
  }

  return (
    <>
      <button
        type="button"
        className="helpBtn"
        onClick={openDrawer}
        aria-label={`How ${title} works`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="How this works"
        data-tour="help-button"
        data-unseen={unseen || undefined}
      >
        <IconHelp />
      </button>

      <Drawer
        anchor="right"
        open={open}
        onClose={() => setOpen(false)}
        slotProps={{ paper: { className: "helpDrawer", role: "dialog", "aria-label": `How ${title} works` } as object }}
      >
        <header className="helpDrawerHead">
          <span className="helpDrawerBadge" aria-hidden>
            <IconHelp />
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="helpDrawerEyebrow">How this works</div>
            <h2 className="helpDrawerTitle">{title}</h2>
          </div>
          <button type="button" className="iconButton" onClick={() => setOpen(false)} aria-label="Close help">
            <IconClose />
          </button>
        </header>

        <div className="helpDrawerBody">
          {help && (
            <>
              <p className="helpDrawerLead">{help.purpose}</p>

              <section>
                <h3 className="helpDrawerH">Steps</h3>
                <ol className="helpSteps">
                  {help.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              </section>

              {help.example && (
                <section className="helpExample">
                  <h3 className="helpDrawerH">Example · {help.example.title}</h3>
                  <table>
                    <tbody>
                      {help.example.rows.map(([k, v]) => (
                        <tr key={k}>
                          <td>{k}</td>
                          <td className="tabular">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {help.example.note && <p className="helpExampleNote">{help.example.note}</p>}
                </section>
              )}

              {help.tips && help.tips.length > 0 && (
                <section className="helpTips">
                  {help.tips.map((t) => (
                    <p key={t}>
                      <IconSparkle aria-hidden />
                      <span>{t}</span>
                    </p>
                  ))}
                </section>
              )}
            </>
          )}

          {flows.map(({ flow, index }) => (
            <section key={flow.key} className="helpFlow">
              <div className="helpFlowHead">
                <div>
                  <div className="helpDrawerEyebrow">Guided flow · step {index + 1} of {flow.steps.length}</div>
                  <h3 className="helpFlowTitle">{flow.title}</h3>
                </div>
                <button type="button" className="button buttonSecondary buttonSm" onClick={() => playFlow(flow.key)}>
                  Play tour <IconArrowRight />
                </button>
              </div>
              <ol className="flowStepper">
                {flow.steps.map((s, i) => {
                  const state = i < index ? "done" : i === index ? "current" : "next";
                  const reachable = canOpen(s.href);
                  const body = (
                    <>
                      <strong>{s.label}</strong>
                      <span>{s.detail}</span>
                      {s.external && (
                        <em className="flowExternal">
                          <IconGlobe aria-hidden /> Partly outside the app
                        </em>
                      )}
                    </>
                  );
                  return (
                    <li key={s.key + i} data-state={state} aria-current={state === "current" ? "step" : undefined}>
                      <span className="flowDot" aria-hidden>
                        {state === "done" ? <IconCheck /> : i + 1}
                      </span>
                      {reachable && state !== "current" ? (
                        <Link href={s.href} className="flowStepBody" onClick={() => setOpen(false)}>
                          {body}
                        </Link>
                      ) : (
                        <div className="flowStepBody">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>

        <footer className="helpDrawerFoot">
          <button
            type="button"
            className="textLink"
            onClick={() => {
              setOpen(false);
              startAppTour();
            }}
          >
            New here? Take the product tour
          </button>
          {canOpen("/hr/settings") && (
            <Link href="/hr/settings#flows" className="textLink" onClick={() => setOpen(false)}>
              All guided flows
            </Link>
          )}
        </footer>
      </Drawer>
    </>
  );
}
