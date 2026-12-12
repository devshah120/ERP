"use client";

import SAHeader from "../../SAHeader";
import TrialForm from "./TrialForm";

/** The product owner starts a free trial for a prospect: company, owner login and a time-boxed key in one step. */
export default function NewTrialPage() {
  return (
    <div className="saPage">
      <SAHeader />
      <main className="saMain">
        <h1 className="saPageTitle">Start a free trial</h1>
        <p className="saPageSub">Creates the prospect&apos;s workspace and a time-limited key with seat limits. Share the login to let them try it.</p>
        <section className="saPanel" style={{ marginTop: "1.5rem" }}>
          <div className="saPanelBody">
            <TrialForm />
          </div>
        </section>
      </main>
    </div>
  );
}
