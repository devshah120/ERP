import crypto, { type KeyObject } from "node:crypto";
import { getEnv } from "@/lib/config/env";
import { AppError } from "@/lib/errors/AppError";

/**
 * Encryption and signing for licences. Two different jobs:
 *
 *  - AES-256-GCM hides what is stored (every licence field in the database)
 *    and what a licence key says. Authenticated, so a changed byte is refused.
 *  - Ed25519 proves a key was issued by the product owner. Only the owner's
 *    Super Admin server holds the private key; every install holds the public
 *    key, so nobody can make or edit a key, hosted or on-premise.
 *
 * Development and test fall back to fixed keys so nothing needs configuring;
 * production needs LICENCE_ENCRYPTION_KEY and LICENCE_PUBLIC_KEY (and
 * LICENCE_PRIVATE_KEY where keys are issued). Nothing here runs for a
 * workspace that has no stored licence, so adding the settings later is safe.
 */

const isProduction = () => getEnv().NODE_ENV === "production";

/* ------------------------------------------------------------------ */
/* Encryption of stored fields                                          */
/* ------------------------------------------------------------------ */

/** Bumped when the encryption key is replaced; old rows keep decrypting with their version's key. */
export const STORAGE_KEY_VERSION = 1;

const DEV_STORAGE_KEY = crypto.createHash("sha256").update("nexora-dev-licence-storage-key").digest();

function storageKey(): Buffer {
  const configured = getEnv().LICENCE_ENCRYPTION_KEY;
  if (configured) {
    const key = Buffer.from(configured, "base64");
    if (key.length !== 32) throw new Error("LICENCE_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
    return key;
  }
  if (isProduction()) throw AppError.badRequest("Licence storage is not configured on this server (LICENCE_ENCRYPTION_KEY).", "LICENCE_NOT_CONFIGURED");
  return DEV_STORAGE_KEY;
}

const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

function seal(key: Buffer, plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < 29) throw new Error("short");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

/** Encrypts a value for storage: `iv + tag + ciphertext`, base64url. */
export function encryptStored(value: unknown): string {
  return b64u(seal(storageKey(), Buffer.from(JSON.stringify(value), "utf8")));
}

export function decryptStored<T>(blob: string): T {
  try {
    return JSON.parse(open(storageKey(), fromB64u(blob)).toString("utf8")) as T;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.badRequest("A stored licence could not be read. The server's licence encryption key may have changed.", "LICENCE_UNREADABLE");
  }
}

/* ------------------------------------------------------------------ */
/* Licence key: encrypted body + signature                              */
/* ------------------------------------------------------------------ */

/**
 * Hides a key's contents from anyone reading the text. An on-premise install
 * has to read it too, so this secret ships in the code: it keeps the contents
 * private from casual eyes, while the signature is what stops forgery.
 */
const PAYLOAD_KEY = crypto.scryptSync("NEXORA-LICENCE-PAYLOAD-V1", "nexora-licence-salt", 32);

/** Ed25519 PKCS#8 header; a 32-byte seed after it makes a private key. */
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const DEV_SEED = crypto.createHash("sha256").update("nexora-dev-licence-signing-seed").digest();

function pemFromEnv(value: string): string {
  const text = value.includes("BEGIN") ? value : Buffer.from(value, "base64").toString("utf8");
  return text.replace(/\\n/g, "\n");
}

/** The signing key: configured on the product owner's server; the fixed development key otherwise. */
export function signingKey(): KeyObject {
  const configured = getEnv().LICENCE_PRIVATE_KEY;
  if (configured) return crypto.createPrivateKey(pemFromEnv(configured));
  if (isProduction()) throw AppError.badRequest("This server cannot issue licence keys (LICENCE_PRIVATE_KEY is not set).", "LICENCE_NOT_CONFIGURED");
  return crypto.createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, DEV_SEED]), format: "der", type: "pkcs8" });
}

/** The verification key every install has. */
export function verifyingKey(): KeyObject {
  const configured = getEnv().LICENCE_PUBLIC_KEY;
  if (configured) return crypto.createPublicKey(pemFromEnv(configured));
  if (isProduction()) throw AppError.badRequest("Licence keys cannot be checked on this server (LICENCE_PUBLIC_KEY is not set).", "LICENCE_NOT_CONFIGURED");
  return crypto.createPublicKey(signingKey());
}

const KEY_PREFIX = "NXL1";

/** Seals and signs a payload into the licence key text. */
export function makeKeyText(payload: unknown): string {
  const body = b64u(seal(PAYLOAD_KEY, Buffer.from(JSON.stringify(payload), "utf8")));
  const signature = crypto.sign(null, Buffer.from(`${KEY_PREFIX}.${body}`), signingKey());
  return `${KEY_PREFIX}.${body}.${b64u(signature)}`;
}

/** Checks the signature, then opens the payload. Anything wrong is one clear error. */
export function readKeyText(text: string): unknown {
  const invalid = () => AppError.badRequest("This licence key is not valid. Check that it was copied completely.", "LICENCE_INVALID");
  const parts = text.replace(/\s+/g, "").split(".");
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX) throw invalid();
  const [, body, sig] = parts;
  try {
    if (!crypto.verify(null, Buffer.from(`${KEY_PREFIX}.${body}`), verifyingKey(), fromB64u(sig))) throw invalid();
    return JSON.parse(open(PAYLOAD_KEY, fromB64u(body)).toString("utf8"));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw invalid();
  }
}

/** The key in lines of 64 characters, for showing and for the .lic file. */
export function wrapKeyText(text: string): string {
  return (text.match(/.{1,64}/g) ?? [text]).join("\n");
}
