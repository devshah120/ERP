import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Literal, not imported: proxy stays free of server-only modules. Same value as SA_COOKIE.
const SA_COOKIE = "erp_sa_token";

/**
 * Optimistic check only: no console cookie → the sign-in page. Every console
 * API verifies the session itself (see requirePlatform), so this is never the
 * security boundary.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith("/superadmin") && pathname !== "/superadmin/login") {
    if (!request.cookies.get(SA_COOKIE)?.value) {
      return NextResponse.redirect(new URL("/superadmin/login", request.url));
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/superadmin/:path*"],
};
