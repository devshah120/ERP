"use client";

import { useState } from "react";
import SAHeader from "../../SAHeader";
import LicenceForm, { type IssuedKey } from "../../LicenceForm";

/** A licence key for an on-premise customer: the company is not on this server, so its name and registered email are typed in. */
export default function OnPremKeyPage() {
  const [issued, setIssued] = useState<IssuedKey | null>(null);
  return (
    <div className="saPage">
      <SAHeader />
      <main className="saMain">
        <h1 className="saPageTitle">On-premise licence key</h1>
        <p className="saPageSub">For a customer who runs the software on their own server. Send them the key; they enter it on first start.</p>
        <section className="saPanel" style={{ marginTop: "1.5rem" }}>
          <div className="saPanelBody">
            {issued ? (
              <>
                <div className="saBanner" style={{ marginBottom: "0.5rem" }}><span>{issued.message}</span></div>
                <textarea className="saInput" readOnly rows={8} value={issued.key} style={{ width: "100%", fontFamily: "monospace", fontSize: "0.75rem" }} />
                <div className="saFormActions">
                  <button type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => navigator.clipboard.writeText(issued.key)}>Copy key</button>
                  <button type="button" className="saBtn saBtnSecondary saBtnSm" onClick={() => setIssued(null)}>Make another</button>
                </div>
              </>
            ) : (
              <LicenceForm onIssued={setIssued} />
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
