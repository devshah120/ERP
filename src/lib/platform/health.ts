import mongoose from "mongoose";
import { getEnv } from "@/lib/config/env";

const STATES: readonly string[] = ["disconnected", "connected", "connecting", "disconnecting"];

/** Only what this server can measure itself: nothing is estimated or assumed. */
export async function healthSnapshot() {
  const conn = mongoose.connection;
  let pingMs: number | null = null;
  let dbOk = false;
  let replicaSet: string | null = null;
  try {
    const t = performance.now();
    await conn.db?.admin().ping();
    pingMs = Math.round(performance.now() - t);
    dbOk = true;
    const hello = (await conn.db?.admin().command({ hello: 1 })) as { setName?: string } | undefined;
    replicaSet = hello?.setName ?? null;
  } catch {
    dbOk = false;
  }
  const env = getEnv();
  const mem = process.memoryUsage();
  return {
    checkedAt: new Date().toISOString(),
    api: { ok: true, uptimeSeconds: Math.round(process.uptime()), node: process.version, rssBytes: mem.rss, heapUsedBytes: mem.heapUsed },
    database: { ok: dbOk, state: STATES[Number(conn.readyState)] ?? "unknown", pingMs, replicaSet, transactions: Boolean(replicaSet) },
    email: { configured: Boolean(env.SMTP_HOST && env.SMTP_FROM) },
    release: process.env.GIT_COMMIT ?? process.env.NEXT_PUBLIC_GIT_COMMIT ?? null,
  };
}
