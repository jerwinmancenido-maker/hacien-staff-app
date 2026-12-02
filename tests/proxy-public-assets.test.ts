import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import {
  config,
  isMachineApiPath,
  isPublicAssetPath,
  proxy,
  PROXY_MATCHER,
  PUBLIC_ASSET_EXACT,
  PUBLIC_ASSET_PREFIXES,
  shouldCheckSession,
} from "@/proxy";

/** Apply the real exported middleware matcher string to a pathname (as Next does). */
function matcherHits(pathname: string): boolean {
  const patterns = Array.isArray(config.matcher) ? config.matcher : [config.matcher];
  return patterns.some((pattern) => {
    const raw = pattern.startsWith("/") ? pattern.slice(1) : pattern;
    const re = new RegExp(`^${raw}$`);
    const path = pathname.startsWith("/") ? pathname.slice(1) : pathname;
    return re.test(path);
  });
}

function loggedOut(url: string) {
  return new NextRequest(url); // no hacien_session cookie
}

describe("proxy public-asset allowlist (security)", () => {
  it("lists only exact icon/favicon/manifest names and brand/_next prefixes (no extension wildcard)", () => {
    // Next 16 file conventions: ○ /icon.png and ○ /apple-icon.png (not bare /icon).
    expect(PUBLIC_ASSET_EXACT).toEqual([
      "/favicon.ico",
      "/icon.png",
      "/apple-icon.png",
      "/site.webmanifest",
      "/sw.js",
    ]);
    expect(PUBLIC_ASSET_PREFIXES).toEqual(["/_next/static", "/_next/image", "/brand/"]);
    const matcherLine = Array.isArray(config.matcher) ? config.matcher[0] : config.matcher;
    expect(matcherLine).toBe(PROXY_MATCHER);
    expect(matcherLine).not.toMatch(/\.\*\??\\\.\(\?:svg/);
    expect(matcherLine).not.toMatch(/svg\|png\|jpg/);
    expect(matcherLine).toContain("brand/");
    expect(matcherLine).toContain("favicon\\.ico$");
    expect(matcherLine).toContain("icon\\.png$");
    expect(matcherLine).toContain("apple-icon\\.png$");
    expect(matcherLine).toContain("site\\.webmanifest$");
    expect(matcherLine).toContain("sw\\.js$");
    // Bare /icon and /apple-icon are not allowlisted.
    expect(matcherLine).not.toMatch(/(?<![\w.-])icon\$/);
    expect(matcherLine).not.toMatch(/apple-icon\$/);
  });

  it("matcher and isPublicAssetPath agree: session check skipped only for allowlisted assets", () => {
    const open = [
      "/brand/logo-full.svg",
      "/brand/logo-wordmark.svg",
      "/brand/icon-32.png",
      "/favicon.ico",
      "/icon.png",
      "/apple-icon.png",
      "/site.webmanifest",
      "/sw.js",
      "/_next/static/chunks/app.js",
      "/_next/image",
    ];
    for (const path of open) {
      expect(isPublicAssetPath(path), path).toBe(true);
      expect(shouldCheckSession(path), path).toBe(false);
      expect(matcherHits(path), `matcher should skip ${path}`).toBe(false);
    }

    const gated = [
      "/api/anything.png",
      "/api/x.svg",
      "/customers/foo.png",
      "/customers/photo.svg",
      "/files/attachments/1.png",
      "/login.png",
      "/evil.ico",
      "/site.webmanifest.bak",
      "/sw.json",
      "/icon",
      "/apple-icon",
      "/brand",
      "/customers",
      "/",
    ];
    for (const path of gated) {
      expect(isPublicAssetPath(path), path).toBe(false);
      expect(shouldCheckSession(path), path).toBe(true);
      expect(matcherHits(path), `matcher should hit ${path}`).toBe(true);
    }
  });

  it("logged out: /icon.png, /apple-icon.png, /favicon.ico and /site.webmanifest and /sw.js are open (200, not 307)", () => {
    for (const path of ["/icon.png", "/apple-icon.png", "/favicon.ico", "/site.webmanifest", "/sw.js"]) {
      expect(shouldCheckSession(path), path).toBe(false);
      expect(matcherHits(path), `matcher should skip ${path}`).toBe(false);
      const res = proxy(loggedOut(`http://localhost${path}`));
      expect(res.status, path).toBe(200);
      expect(res.headers.get("location"), path).toBeNull();
    }
  });

  it("logged out: trailing segments under favicon/icon.png/apple-icon.png/manifest stay gated", () => {
    for (const path of [
      "/favicon.ico/anything",
      "/favicon.ico/x",
      "/icon.png/x",
      "/apple-icon.png/x",
      "/site.webmanifest/x",
      "/sw.js/x",
      "/icon/x",
    ]) {
      expect(isPublicAssetPath(path), path).toBe(false);
      expect(shouldCheckSession(path), path).toBe(true);
      expect(matcherHits(path), `matcher should hit ${path}`).toBe(true);
      const res = proxy(loggedOut(`http://localhost${path}`));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location"), path).toBe("http://localhost/login");
    }
  });

  it("logged out: /api/* answers 401 JSON (fetch clients can't show the login page), /customers/foo.png still gets the session redirect", () => {
    for (const path of ["/api/anything.png", "/api/x.svg"]) {
      expect(shouldCheckSession(path)).toBe(true);
      expect(matcherHits(path)).toBe(true);
      const res = proxy(loggedOut(`http://localhost${path}`));
      expect(res.status, path).toBe(401);
      expect(res.headers.get("location"), path).toBeNull();
    }
    const page = "/customers/foo.png";
    expect(shouldCheckSession(page)).toBe(true);
    expect(matcherHits(page)).toBe(true);
    const res = proxy(loggedOut(`http://localhost${page}`));
    expect(res.status, page).toBe(307);
    expect(res.headers.get("location"), page).toBe("http://localhost/login");
  });

  it("logged out: /brand logos, favicon, icons and manifest pass without a session", () => {
    for (const path of [
      "/brand/logo-full.svg",
      "/brand/logo-wordmark.svg",
      "/favicon.ico",
      "/icon.png",
      "/apple-icon.png",
      "/site.webmanifest",
    ]) {
      expect(shouldCheckSession(path)).toBe(false);
      expect(matcherHits(path)).toBe(false);
      const res = proxy(loggedOut(`http://localhost${path}`));
      expect(res.status, path).toBe(200);
      expect(res.headers.get("location"), path).toBeNull();
    }
  });

  it("logged out: /files/* still 401 (unchanged)", () => {
    const res = proxy(loggedOut("http://localhost/files/business-documents/abc"));
    expect(res.status).toBe(401);
  });

  it("logged out: /api/v1 skips the session cookie and other /api routes still answer 401", () => {
    expect(isMachineApiPath("/api/v1")).toBe(true);
    expect(isMachineApiPath("/api/v1/health")).toBe(true);
    expect(isMachineApiPath("/api/v1/customers")).toBe(true);
    expect(isMachineApiPath("/api/v10")).toBe(false);
    expect(isMachineApiPath("/api/v1x")).toBe(false);
    expect(isMachineApiPath("/api/items/search")).toBe(false);

    for (const path of ["/api/v1", "/api/v1/health", "/api/v1/customers"]) {
      const res = proxy(loggedOut(`http://localhost${path}`));
      expect(res.status, path).toBe(200);
      expect(res.headers.get("location"), path).toBeNull();
    }
    const sessionApi = proxy(loggedOut("http://localhost/api/items/search"));
    expect(sessionApi.status).toBe(401);
  });
});

describe("proxy signed-out server-action submits (F2, finding 1277)", () => {
  function actionPost(url: string) {
    return new NextRequest(url, { method: "POST", headers: { "next-action": "test-action-id" } });
  }

  it("answers a cookie-less action POST with the action-redirect transport to /login (not a plain 307)", () => {
    const res = proxy(actionPost("http://localhost/cash/expenses/new"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-action-redirect")).toBe("/login;push");
    expect(res.headers.get("location")).toBeNull();
  });

  it("a cookie-less POST without the action header still gets the plain page redirect", () => {
    const res = proxy(new NextRequest("http://localhost/cash/expenses/new", { method: "POST" }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost/login");
    expect(res.headers.get("x-action-redirect")).toBeNull();
  });

  it("a cookie-less /api POST still answers 401 JSON (API calls carry no action header)", () => {
    const res = proxy(new NextRequest("http://localhost/api/items/search", { method: "POST" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("x-action-redirect")).toBeNull();
  });
});
