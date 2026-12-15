import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),

  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(15 * 60),
  JWT_REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60),

  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(10 * 60),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().positive().default(60),
  OTP_MAX_RESENDS_PER_WINDOW: z.coerce.number().int().positive().default(5),

  LOGIN_MAX_FAILED_ATTEMPTS: z.coerce.number().int().positive().default(5),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().positive().default(15),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().optional(),

  /**
   * Whether auth cookies are HTTPS-only. Defaults to on in production. Set to
   * "false" only when the app is served over plain HTTP (e.g. http://IP:port
   * with no domain/certificate) — otherwise browsers drop the cookies and
   * sign-in never sticks.
   */
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),

  // ── Super Admin (product owner) ──────────────────────────────────────────
  // Static credentials checked at login time — no DB record needed.
  SUPERADMIN_EMAIL: z.string().email().optional(),
  SUPERADMIN_PASSWORD_HASH: z.string().min(1).optional(),
  SUPERADMIN_PASSWORD: z.string().min(1).optional(),
  /** Separate signing secret for the SA JWT cookie. */
  SA_JWT_SECRET: z.string().min(32).optional(),

  // ── Licensing ────────────────────────────────────────────────────────────
  /** 32 random bytes, base64: encrypts every licence record at rest. Required once a licence is stored. */
  LICENCE_ENCRYPTION_KEY: z.string().min(1).optional(),
  /** Ed25519 private key (PEM, base64). Only the product owner's Super Admin server has it: it signs licence keys. */
  LICENCE_PRIVATE_KEY: z.string().min(1).optional(),
  /** Ed25519 public key (PEM, base64). Every install verifies licence keys with it. */
  LICENCE_PUBLIC_KEY: z.string().min(1).optional(),

  /** Encrypts secrets the platform console stores (MFA seeds). Derived from the console secret when unset. */
  PLATFORM_ENCRYPTION_KEY: z.string().min(32).optional(),
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

/** Validates process.env once and caches the result. Throws on first access if misconfigured, never falls back to guessed defaults for required values. */
export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}
