import { z } from "zod";
import type { Types } from "mongoose";
import { PlatformSetting } from "@/models/platform";

/** Console security policy (Security → Policy). */
export const securityPolicySchema = z.object({
  /** Sign out after this many idle minutes (5 – 480). */
  sessionIdleMinutes: z.coerce.number().int().min(5).max(480).default(120),
  /** Longest a session lasts, idle or not (1 – 8 hours). */
  sessionMaxHours: z.coerce.number().int().min(1).max(8).default(8),
  /** Every administrator must set up an authenticator before using the console. */
  requireMfa: z.boolean().default(false),
  /** Exact IPv4 / IPv6 addresses or IPv4 CIDR ranges; empty = any address. */
  ipAllowlist: z.array(z.string().trim().min(1).max(64)).max(100).default([]),
  maxFailedAttempts: z.coerce.number().int().min(3).max(20).default(5),
  lockoutMinutes: z.coerce.number().int().min(1).max(1440).default(15),
});
export type SecurityPolicy = z.infer<typeof securityPolicySchema>;

const SECURITY_KEY = "security";

export async function getSecurityPolicy(): Promise<SecurityPolicy> {
  const row = await PlatformSetting.findOne({ key: SECURITY_KEY }).lean();
  return securityPolicySchema.parse(row?.value ?? {});
}

export async function saveSecurityPolicy(value: SecurityPolicy, adminId: Types.ObjectId): Promise<SecurityPolicy> {
  const clean = securityPolicySchema.parse(value);
  await PlatformSetting.updateOne({ key: SECURITY_KEY }, { $set: { value: clean, updatedById: adminId } }, { upsert: true });
  return clean;
}

// ── IP allowlist ────────────────────────────────────────────────────────────

function ipv4ToInt(ip: string): number | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/** "::ffff:10.0.0.1" → "10.0.0.1". */
function plainIp(ip: string): string {
  return ip.trim().toLowerCase().replace(/^::ffff:/, "");
}

export function isValidAllowEntry(entry: string): boolean {
  const e = entry.trim();
  const cidr = e.match(/^(.+)\/(\d{1,2})$/);
  if (cidr) return ipv4ToInt(cidr[1]) !== null && Number(cidr[2]) <= 32;
  return ipv4ToInt(e) !== null || /^[0-9a-f:]+$/i.test(e);
}

/** True when the list is empty or the address matches an entry. Unknown address + non-empty list = refused. */
export function ipAllowed(ip: string | undefined, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true;
  if (!ip) return false;
  const addr = plainIp(ip);
  const n = ipv4ToInt(addr);
  for (const raw of allowlist) {
    const entry = plainIp(raw);
    const cidr = entry.match(/^(.+)\/(\d{1,2})$/);
    if (cidr) {
      const base = ipv4ToInt(cidr[1]);
      const bits = Number(cidr[2]);
      if (base === null || n === null || bits > 32) continue;
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      if (((n & mask) >>> 0) === ((base & mask) >>> 0)) return true;
    } else if (entry === addr) {
      return true;
    }
  }
  return false;
}
