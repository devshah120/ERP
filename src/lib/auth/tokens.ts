import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { getEnv } from "@/lib/config/env";
import { ALL_PERMISSION_KEYS } from "@/lib/auth/permissionCatalog";

export interface AccessTokenPayload {
  sub: string; // userId
  businessId: string;
  roleId: string;
  /** Snapshot of the user's permissions at issue time. Short TTL keeps staleness bounded. */
  permissions: string[];
  branchIds: string[];
  warehouseIds: string[];
  /** Products the workspace has bought. Absent on tokens issued before products existed (= ERP). */
  products?: string[];
  /** Set while the user still has to replace a temporary password; every API but the password change refuses the token. */
  mustChangePassword?: boolean;
}

/**
 * The permissions travel in the token as a bitmap over the catalog's keys
 * (sorted), not as a list: a role with a few hundred rights made the cookie
 * several KB, which nginx refused (502 on sign-in) and browsers drop past 4 KB.
 * `pv` fingerprints the key list, so a token issued before the catalog changed
 * is refused (the client refreshes it) instead of being read against new
 * positions. Keys outside the catalog (`*`, retired keys) stay a list (`px`).
 */
interface WirePermissions {
  pm: string;
  pv: string;
  px?: string[];
}

let table: { keys: string[]; index: Map<string, number>; version: string } | null = null;
function permissionTable() {
  if (!table) {
    const keys = [...ALL_PERMISSION_KEYS].sort();
    table = {
      keys,
      index: new Map(keys.map((k, i) => [k, i])),
      version: crypto.createHash("sha256").update(keys.join("\n")).digest("base64url").slice(0, 12),
    };
  }
  return table;
}

export function encodePermissions(permissions: readonly string[]): WirePermissions {
  const t = permissionTable();
  const bits = Buffer.alloc(Math.ceil(t.keys.length / 8));
  const extra: string[] = [];
  for (const p of new Set(permissions)) {
    const i = t.index.get(p);
    if (i === undefined) extra.push(p);
    else bits[i >> 3] |= 1 << (i & 7);
  }
  return { pm: bits.toString("base64url"), pv: t.version, ...(extra.length ? { px: extra } : {}) };
}

export function decodePermissions(wire: WirePermissions): string[] {
  const t = permissionTable();
  if (wire.pv !== t.version) throw new Error("Permission catalog changed since the token was issued");
  const bits = Buffer.from(wire.pm, "base64url");
  const out: string[] = [];
  for (let i = 0; i < t.keys.length; i++) if (bits[i >> 3] & (1 << (i & 7))) out.push(t.keys[i]);
  return wire.px?.length ? [...out, ...wire.px] : out;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  const { JWT_ACCESS_SECRET, JWT_ACCESS_TTL_SECONDS } = getEnv();
  const { permissions, ...rest } = payload;
  return jwt.sign({ ...rest, ...encodePermissions(permissions) }, JWT_ACCESS_SECRET, { expiresIn: JWT_ACCESS_TTL_SECONDS });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const { JWT_ACCESS_SECRET } = getEnv();
  const raw = jwt.verify(token, JWT_ACCESS_SECRET) as Omit<AccessTokenPayload, "permissions"> & Partial<WirePermissions> & { permissions?: string[] };
  const { pm, pv, px, permissions, ...rest } = raw;
  // Tokens signed before the bitmap carry the list itself (gone within one access-token TTL).
  if (Array.isArray(permissions)) return { ...rest, permissions };
  if (typeof pm !== "string" || typeof pv !== "string") throw new Error("Access token has no permissions");
  return { ...rest, permissions: decodePermissions({ pm, pv, px }) };
}

/**
 * Refresh tokens are opaque random strings, not JWTs — the server holds the
 * source of truth (a hash in the `sessions` collection) so an individual
 * session can be revoked instantly. Only the hash is ever persisted.
 */
export function generateRefreshToken(): string {
  return crypto.randomBytes(48).toString("hex");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}
