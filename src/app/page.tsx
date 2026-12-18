import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { REFRESH_TOKEN_COOKIE } from "@/lib/auth/cookies";
import { getServerAuthContext } from "@/lib/auth/serverContext";
import Landing from "@/components/landing/Landing";

/**
 * The front door. A visitor with a valid session goes straight to their
 * workspace; everyone else sees the product landing page. A leftover refresh
 * cookie alone is not enough to skip it (it may be stale, and following it
 * would bounce through the dashboard to sign-in), but it turns the sign-in
 * buttons into "Open workspace".
 */
export default async function RootPage() {
  if (await getServerAuthContext()) redirect("/dashboard");
  const jar = await cookies();
  return <Landing returning={Boolean(jar.get(REFRESH_TOKEN_COOKIE)?.value)} />;
}
