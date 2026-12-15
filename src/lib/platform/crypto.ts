import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { getEnv } from "@/lib/config/env";

/**
 * Secrets the console keeps (TOTP seeds, later provider keys) are stored
 * AES-256-GCM encrypted. The key is PLATFORM_ENCRYPTION_KEY when set, else
 * derived from the platform signing secret, never the raw workspace secret.
 */
function encryptionKey(): Buffer {
  const env = getEnv();
  const base = env.PLATFORM_ENCRYPTION_KEY ?? `${platformSigningSecret()}:encryption`;
  return createHash("sha256").update(base).digest();
}

/**
 * The secret that signs console session tokens. SA_JWT_SECRET when set;
 * otherwise an HMAC of the workspace secret, so a workspace token can never
 * verify as a console token.
 */
export function platformSigningSecret(): string {
  const env = getEnv();
  if (env.SA_JWT_SECRET) return env.SA_JWT_SECRET;
  return createHmac("sha256", env.JWT_ACCESS_SECRET).update("nexora-platform-console").digest("hex");
}

/** "v1.<iv>.<tag>.<ciphertext>", base64url parts. */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string): string {
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Unreadable secret");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(a).digest();
  const db = createHash("sha256").update(b).digest();
  return timingSafeEqual(da, db);
}
