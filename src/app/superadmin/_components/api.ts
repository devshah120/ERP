"use client";

/** Errors the console's APIs answer: message for people, code for screens. */
export class SAError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly errors?: unknown[]
  ) {
    super(message);
  }
}

/** Field → message from a Zod validation failure, for showing errors beside fields. */
export function fieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof SAError) || !Array.isArray(err.errors)) return {};
  const out: Record<string, string> = {};
  for (const e of err.errors as { path?: (string | number)[]; message?: string }[]) {
    const key = e.path?.[e.path.length - 1];
    if (key !== undefined && e.message && !out[String(key)]) out[String(key)] = e.message;
  }
  return out;
}

/**
 * Every console request. A lapsed session goes to the sign-in page; a pending
 * password change or MFA setup goes to the account page.
 */
export async function saFetch<T>(url: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    cache: "no-store",
  });
  let body: { success?: boolean; data?: T; message?: string; code?: string; errors?: unknown[] } = {};
  try {
    body = await res.json();
  } catch {
    // Non-JSON (e.g. a proxy error page).
  }
  if (res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/superadmin/login")) {
    // A full load on purpose: it drops the ended session's client state.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/superadmin/login?expired=1");
  }
  if (
    res.status === 403 &&
    (body.code === "SA_PASSWORD_CHANGE_REQUIRED" || body.code === "SA_MFA_SETUP_REQUIRED") &&
    typeof window !== "undefined" &&
    !window.location.pathname.startsWith("/superadmin/account")
  ) {
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/superadmin/account");
  }
  if (!res.ok || body.success === false) {
    const msg = body.code === "VALIDATION_ERROR" && Array.isArray(body.errors) && body.errors.length
      ? String((body.errors[0] as { message?: string }).message ?? body.message)
      : (body.message ?? `Request failed (${res.status})`);
    throw new SAError(msg, res.status, body.code ?? "ERROR", body.errors);
  }
  return body.data as T;
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

/** Query string from an object, skipping empty values. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
}
