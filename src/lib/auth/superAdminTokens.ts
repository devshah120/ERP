import jwt from "jsonwebtoken";
import { platformSigningSecret } from "@/lib/platform/crypto";

/** A console session token: names a PlatformSession row, which is checked on every request. */
export interface SATokenPayload {
  typ: "platform-session";
  sid: string;
  aid: string;
}

/** Between a correct password and the authenticator code. */
export interface SAChallengePayload {
  typ: "platform-mfa";
  aid: string;
}

export const SA_SESSION_MAX_SECONDS = 8 * 60 * 60;
export const SA_CHALLENGE_SECONDS = 5 * 60;

export function signSAToken(sessionId: string, adminId: string, ttlSeconds = SA_SESSION_MAX_SECONDS): string {
  const payload: SATokenPayload = { typ: "platform-session", sid: sessionId, aid: adminId };
  return jwt.sign(payload, platformSigningSecret(), { expiresIn: ttlSeconds, audience: "nexora-platform" });
}

/** Verifies and decodes a console token. Throws if invalid, expired or of another kind. */
export function verifySAToken(token: string): SATokenPayload {
  const p = jwt.verify(token, platformSigningSecret(), { audience: "nexora-platform" }) as Partial<SATokenPayload>;
  if (p.typ !== "platform-session" || !p.sid || !p.aid) throw new Error("Not a console session token");
  return p as SATokenPayload;
}

export function signSAChallenge(adminId: string): string {
  const payload: SAChallengePayload = { typ: "platform-mfa", aid: adminId };
  return jwt.sign(payload, platformSigningSecret(), { expiresIn: SA_CHALLENGE_SECONDS, audience: "nexora-platform-mfa" });
}

export function verifySAChallenge(token: string): SAChallengePayload {
  const p = jwt.verify(token, platformSigningSecret(), { audience: "nexora-platform-mfa" }) as Partial<SAChallengePayload>;
  if (p.typ !== "platform-mfa" || !p.aid) throw new Error("Not a sign-in challenge");
  return p as SAChallengePayload;
}

export const SA_COOKIE = "erp_sa_token";
export const SA_CHALLENGE_COOKIE = "erp_sa_mfa";
