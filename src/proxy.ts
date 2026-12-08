// Optimistic check only: send visitors without a session cookie to /login.
// Real permission checks happen on the server in every page and action.

import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = ["/login", "/forgot-password", "/reset-password", "/unsubscribe"];

/**
 * Exact public asset paths that skip the session gate (favicon, app icons, PWA
 * manifest). Prefixes are listed separately — never a generic file-extension rule.
 *
 * `/icon.png` and `/apple-icon.png` are the App Router metadata file-convention
 * routes produced by `src/app/icon.png` and `src/app/apple-icon.png` (see
 * `next build` route list: `○ /icon.png`, `○ /apple-icon.png`). `/favicon.ico`
 * comes from `public/`; `/site.webmanifest` is the settings-served route
 * handler `src/app/site.webmanifest/route.ts` (Company Profile slice 4).
 * `/sw.js` is the static push-carrier service worker from `public/`
 * (Phase 3 #63) — inert (no fetch handling, no caching), and public so
 * the browser's update checks keep working after a session expires.
 */
export const PUBLIC_ASSET_EXACT = [
  "/favicon.ico",
  "/icon.png",
  "/apple-icon.png",
  "/site.webmanifest",
  "/sw.js",
] as const;

/** Public asset path prefixes (Next internals + brand kit under /public/brand/). */
export const PUBLIC_ASSET_PREFIXES = ["/_next/static", "/_next/image", "/brand/"] as const;

/**
 * Final middleware matcher (must be a static string for Next to parse at build time).
 * Exact names are `$`-anchored so /icon.png/x, /favicon.ico/anything, etc. still hit the proxy.
 */
export const PROXY_MATCHER =
  "/((?!_next/static|_next/image|brand/|favicon\\.ico$|icon\\.png$|apple-icon\\.png$|site\\.webmanifest$|sw\\.js$).*)";

/** True when the path is a no-auth static asset (matcher + proxy share this list). */
export function isPublicAssetPath(pathname: string): boolean {
  if (PUBLIC_ASSET_EXACT.includes(pathname as (typeof PUBLIC_ASSET_EXACT)[number])) return true;
  if (pathname.startsWith("/_next/static/") || pathname === "/_next/static") return true;
  if (pathname.startsWith("/_next/image/") || pathname === "/_next/image") return true;
  // Brand kit folder only — bare /brand is not public.
  if (pathname.startsWith("/brand/")) return true;
  return false;
}

/**
 * Whether the proxy session check should run for this pathname.
 * Mirrors `config.matcher`: returns false for the same paths the matcher skips.
 */
export function shouldCheckSession(pathname: string): boolean {
  return !isPublicAssetPath(pathname);
}

/**
 * /api/v1 authenticates with Authorization: Bearer, not the session cookie.
 * The route handlers reject a missing or bad key. Other /api routes stay on the cookie.
 */
export function isMachineApiPath(pathname: string): boolean {
  return pathname === "/api/v1" || pathname.startsWith("/api/v1/");
}

/**
 * The public store-photo route (Store Catalogue PR 3, catalogue plan
 * section 3.6): the app's FIRST public /files/ route. The exemption is
 * scoped to EXACTLY the /files/store-photo/ prefix - bare
 * /files/store-photo, lookalike prefixes (/files/store-photos/...) and
 * every other /files/ family (attachments, business-documents,
 * catalogue-photo, ...) stay behind the session gate. The route itself
 * is the security boundary: it serves bytes only while the photo's
 * record is in the served set.
 */
export function isPublicStorePhotoPath(pathname: string): boolean {
  return pathname.startsWith("/files/store-photo/");
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // Defense in depth: even if the matcher is widened later, public assets stay open.
  if (isPublicAssetPath(pathname)) return NextResponse.next();
  if (isPublicStorePhotoPath(pathname)) return NextResponse.next();
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  if (isMachineApiPath(pathname)) return NextResponse.next();
  if (!req.cookies.has("hacien_session")) {
    // Server-action submits (F2, finding 1277): a plain redirect makes the
    // action client follow the POST to /login, choke on the answer, and land
    // on the generic error page. Answer with the action-redirect transport —
    // the same header a redirect() inside an action produces — so the
    // client navigates to /login and the user can sign back in.
    if (req.method === "POST" && req.headers.has("next-action")) {
      return new NextResponse(null, { status: 200, headers: { "x-action-redirect": "/login;push" } });
    }
    // File downloads answer 401 instead of redirecting to the login page.
    if (pathname.startsWith("/files/")) {
      return new NextResponse("Sign in to download this file.", {
        status: 401,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
      });
    }
    // API calls answer 401 JSON instead of redirecting: a fetch client
    // cannot show the login page, and a redirect would surface as an
    // unreadable (non-JSON) answer.
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ ok: false, message: "Sign in again and try that." }, { status: 401 });
    }
    return NextResponse.redirect(new URL("/login", req.url));
  }
  return NextResponse.next();
}

export const config = {
  // Static string required by Next — keep identical to PROXY_MATCHER (tested).
  matcher: [
    "/((?!_next/static|_next/image|brand/|favicon\\.ico$|icon\\.png$|apple-icon\\.png$|site\\.webmanifest$|sw\\.js$).*)",
  ],
};
