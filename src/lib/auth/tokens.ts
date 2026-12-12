import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { getEnv } from "@/lib/config/env";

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
  /** Licensed HRMS modules. Absent on older tokens (= every module of the products). */
  modules?: string[];
  /** Set while the user still has to replace a temporary password; every API but the password change refuses the token. */
  mustChangePassword?: boolean;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  const { JWT_ACCESS_SECRET, JWT_ACCESS_TTL_SECONDS } = getEnv();
  return jwt.sign(payload, JWT_ACCESS_SECRET, { expiresIn: JWT_ACCESS_TTL_SECONDS });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const { JWT_ACCESS_SECRET } = getEnv();
  return jwt.verify(token, JWT_ACCESS_SECRET) as AccessTokenPayload;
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
