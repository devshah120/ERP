import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from "@/lib/auth/cookies";
import Landing from "@/components/landing/Landing";

/**
 * The front door. Someone already signed in (an access or refresh cookie) goes
 * straight to their workspace; everyone else sees the product landing page.
 * The cookie check is only a shortcut: the workspace verifies the session itself.
 */
export default async function RootPage() {
  const jar = await cookies();
  if (jar.get(ACCESS_TOKEN_COOKIE)?.value || jar.get(REFRESH_TOKEN_COOKIE)?.value) {
    redirect("/dashboard");
  }
  return <Landing />;
}
