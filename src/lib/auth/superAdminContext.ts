import { NextResponse } from "next/server";
import { getEnv } from "@/lib/config/env";
import { SA_COOKIE, SA_CHALLENGE_COOKIE, SA_CHALLENGE_SECONDS } from "@/lib/auth/superAdminTokens";
import type { SignInResult } from "@/lib/platform/auth";

function cookieBase() {
  const { NODE_ENV, COOKIE_SECURE } = getEnv();
  return {
    httpOnly: true,
    secure: COOKIE_SECURE ? COOKIE_SECURE === "true" : NODE_ENV === "production",
    // Strict: the console is never reached from another site's link with a live session.
    sameSite: "strict" as const,
    path: "/",
  };
}

/** Sets the console session cookie (and drops a pending challenge). */
export function setSACookie(res: NextResponse, token: string, maxAgeSeconds: number): void {
  res.cookies.set(SA_COOKIE, token, { ...cookieBase(), maxAge: maxAgeSeconds });
  res.cookies.set(SA_CHALLENGE_COOKIE, "", { ...cookieBase(), maxAge: 0 });
}

export function clearSACookie(res: NextResponse): void {
  res.cookies.set(SA_COOKIE, "", { ...cookieBase(), maxAge: 0 });
  res.cookies.set(SA_CHALLENGE_COOKIE, "", { ...cookieBase(), maxAge: 0 });
}

export function setSAChallengeCookie(res: NextResponse, challenge: string): void {
  res.cookies.set(SA_CHALLENGE_COOKIE, challenge, { ...cookieBase(), maxAge: SA_CHALLENGE_SECONDS });
}

/** Writes a sign-in result onto the response: the session cookie, or the MFA challenge cookie. */
export function applySignIn(res: NextResponse, result: SignInResult): void {
  if (result.kind === "session") setSACookie(res, result.token, result.maxAgeSeconds);
  else setSAChallengeCookie(res, result.challenge);
}
