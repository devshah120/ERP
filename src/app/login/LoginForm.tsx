"use client";

import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { apiFetch, ApiError } from "@/lib/api/client";
import StaffloomLogo from "@/components/ui/StaffloomLogo";
import FestivePanel from "@/components/auth/festive/FestivePanel";
import { IconEye, IconEyeOff } from "@/components/icons";
import { safeNext } from "@/lib/auth/safeNext";

/**
 * Sign-in: the season / festival panel on the left (stacked on top on
 * phones) and the form on a white panel on the right. Styles: `.lg*` in
 * globals.css; fonts from ./layout.tsx.
 */
export default function LoginForm({ seasonId }: { seasonId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const justVerified = searchParams.get("verified") === "1";
  const justReset = searchParams.get("reset") === "1";
  const next = safeNext(searchParams.get("next"));

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; code: string } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const res = await apiFetch<{ superAdmin?: boolean; redirectTo?: string; user?: { mustChangePassword?: boolean } }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
          rememberMe,
        }),
      });
      if (res?.superAdmin && res.redirectTo) {
        router.push(res.redirectTo);
      } else if (res?.user?.mustChangePassword) {
        router.push(`/change-password?next=${encodeURIComponent(next)}`);
      } else {
        router.push(next);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? { message: err.message, code: err.code }
          : { message: "Could not reach the server. Check your connection and try again.", code: "NETWORK" }
      );
      setSubmitting(false);
    }
  }

  return (
    <div className="lgPage">
      <FestivePanel serverSeasonId={seasonId} />

      <main className="lgFormPanel">
        <div className="lgFormInner">
          <Link href="/" className="lgLogo" aria-label="Staffloom home">
            <StaffloomLogo />
          </Link>

          <h1>Welcome Back!</h1>
          <p className="lgLead">Sign in to manage your sales, stock, accounts and people.</p>

          {justVerified && (
            <div className="lgAlert lgAlertSuccess" role="status">
              Your business is verified. Sign in to get started.
            </div>
          )}
          {justReset && (
            <div className="lgAlert lgAlertSuccess" role="status">
              Password updated and all other sessions signed out. Sign in with your new password.
            </div>
          )}
          {error && (
            <div className="lgAlert lgAlertError" role="alert">
              {error.message}
              {error.code === "ACCOUNT_LOCKED" && (
                <>
                  {" "}
                  <Link href="/forgot-password" className="lgLink">
                    Reset your password
                  </Link>{" "}
                  to unlock it now.
                </>
              )}
            </div>
          )}

          <form className="lgForm" onSubmit={handleSubmit}>
            <div className="lgField">
              <label htmlFor="email">Email</label>
              <div className="lgInput">
                <input
                  id="email"
                  type="email"
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@business.com"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </div>
            </div>

            <div className="lgField">
              <label htmlFor="password">Password</label>
              <div className="lgInput">
                <input
                  id="password"
                  className="lgHasEye"
                  type={showPassword ? "text" : "password"}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="lgEye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <IconEye /> : <IconEyeOff />}
                </button>
              </div>
            </div>

            <div className="lgRow">
              <label className="lgRemember">
                <input type="checkbox" checked={rememberMe} onChange={(e) => setRememberMe(e.target.checked)} />
                Keep me signed in
              </label>
              <Link href="/forgot-password" className="lgLink">
                Forgot password?
              </Link>
            </div>

            <button type="submit" className="lgButton" disabled={submitting} data-save>
              {submitting ? (
                <>
                  <span className="spinner" /> Signing in…
                </>
              ) : (
                <>
                  Sign in <span className="lgArrow" aria-hidden>→</span>
                </>
              )}
            </button>
          </form>

          <p className="lgAlt">
            New to Staffloom? <Link href="/register" className="lgLink">Register your business</Link>
          </p>
        </div>
      </main>
    </div>
  );
}
