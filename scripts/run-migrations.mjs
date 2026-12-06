/**
 * Runs each file in migrations/ (.js / .mjs) once, in filename order.
 * Called by the deploy (.github/workflows/deploy.yml) before the new build
 * goes live; safe to run by hand too:  node scripts/run-migrations.mjs
 *
 * - Env comes from the same files Next.js reads (.env.production, .env.local, …),
 *   so a migration sees the server's MONGODB_URI without the deploy sourcing
 *   secrets in the shell.
 * - Applied names are kept in .migrations-applied (on the server only, gitignored).
 * - A failing migration stops here with exit 1: the deploy aborts, the old build
 *   keeps running, and the same migration is retried on the next deploy. Write
 *   migrations so a half-finished run can safely run again.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import nextEnv from "@next/env";

const root = process.cwd();
const dir = path.join(root, "migrations");
const ledger = path.join(root, ".migrations-applied");
const TIMEOUT_MS = 20 * 60 * 1000;

nextEnv.loadEnvConfig(root, false, { info: () => {}, error: console.error });

if (!existsSync(dir)) {
  console.log("No migrations/ folder: nothing to run.");
  process.exit(0);
}

const applied = new Set(
  existsSync(ledger) ? readFileSync(ledger, "utf8").split(/\r?\n/).filter(Boolean) : []
);
const pending = readdirSync(dir)
  .filter((f) => /\.(m?js)$/.test(f) && !applied.has(f))
  .sort();

if (pending.length === 0) {
  console.log("Migrations up to date.");
  process.exit(0);
}

for (const name of pending) {
  console.log(`Running migration: ${name}`);
  const run = spawnSync(process.execPath, [path.join(dir, name)], {
    stdio: "inherit",
    env: process.env,
    timeout: TIMEOUT_MS,
  });
  if (run.status !== 0) {
    const why = run.error ? run.error.message : `exit code ${run.status ?? run.signal}`;
    console.error(`Migration ${name} failed (${why}). Deploy stopped; old build still live.`);
    process.exit(1);
  }
  appendFileSync(ledger, `${name}\n`);
}

console.log(`Applied ${pending.length} migration(s).`);
