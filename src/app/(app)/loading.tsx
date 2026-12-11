/** Shown inside the app shell while the next screen loads (the sidebar and top bar stay put). */
export default function Loading() {
  return (
    <div className="pageLoader" role="status" aria-live="polite">
      <span className="spinner" />
      <span>Loading…</span>
    </div>
  );
}
