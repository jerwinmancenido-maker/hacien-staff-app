import { readdirSync, readFileSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isRecordRoute } from "@/lib/record-routes";

// Phase 3 #55 (P3-C): at phone width a record page slides in from the
// right on the shared base motion token. One mechanism: AppFrame marks
// <main> with .record-enter while a record route is shown (the route
// set lives in src/lib/record-routes.ts) and globals.css runs the
// entry animation inside the ≤640px + no-preference gate. These tests
// pin the route set against the real router (a future [id] page cannot
// quietly miss the slide, and a list can never inherit it), the CSS
// gate and tokens, and the AppFrame wiring.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const ID = "cm123abc456def789";

describe("record routes — the matcher", () => {
  it("matches one record page in every section of the set", () => {
    for (const path of [
      `/quotes/${ID}`,
      `/sales-orders/${ID}`,
      `/purchase-orders/${ID}`,
      `/receiving/${ID}`,
      `/contacts/${ID}`,
      `/customers/${ID}`,
      `/suppliers/${ID}`,
      `/items/${ID}`,
      `/store-orders/${ID}`,
      `/billing/billings/${ID}`,
      `/billing/collections/${ID}`,
      `/cash/accounts/${ID}`,
      `/cash/expenses/${ID}`,
      `/cash/transfers/${ID}`,
      `/payables/payments/${ID}`,
      `/settings/users/${ID}`,
    ]) {
      expect(isRecordRoute(path), path).toBe(true);
    }
  });

  it("never matches lists, static pages at record depth, or deeper pages", () => {
    for (const path of [
      "/",
      "/quotes",
      "/quotes/new",
      "/items/new",
      "/items/compare",
      "/items/history",
      "/items/import",
      "/items/duplicates",
      "/sales-orders/aging",
      "/sales-orders/dispatch",
      "/purchase-orders/new",
      "/settings/users/new",
      "/cash/accounts/new",
      `/quotes/${ID}/edit`,
      `/sales-orders/${ID}/edit`,
      `/sales-orders/${ID}/purchase-orders`,
      `/sales-orders/${ID}/returns/new`,
      `/purchase-orders/${ID}/bill`,
      `/purchase-orders/${ID}/returns/new`,
      "/books/sales",
      "/books/disbursements",
      "/billing",
      "/settings",
      "/approvals",
      "/search",
    ]) {
      expect(isRecordRoute(path), path).toBe(false);
    }
  });
});

describe("record routes — census against the app router", () => {
  const appDir = join(process.cwd(), "src/app/(app)");

  const pageFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }) as Dirent[]) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "page.tsx") pageFiles.push(full);
    }
  };
  walk(appDir);

  // Router path for a page file: drop the (app) group and page.tsx,
  // and stand a sample id in for every [param] segment.
  const routeOf = (file: string) =>
    "/" +
    file
      .slice(appDir.length + 1)
      .split("/")
      .filter((seg) => seg !== "page.tsx" && !seg.startsWith("("))
      .map((seg) => (seg.startsWith("[") ? ID : seg))
      .join("/");

  it("finds the router's pages", () => {
    expect(pageFiles.length).toBeGreaterThan(60);
  });

  // Named exclusions: a param-last page that is NOT a record page.
  // /books/[register] shows a Books register (sales, disbursements, …)
  // — registers sit on the plan's never-animate list, so the matcher
  // must keep returning false for it. Any OTHER future param-last page
  // fails this census until it is classified here or in the matcher.
  const NOT_RECORDS = new Set(["/books/[register]", "/store-catalogue/by-item/[itemId]"]);

  it("every [id] record page is in the set; nothing else is", () => {
    for (const file of pageFiles) {
      const rawSegs = file
        .slice(appDir.length + 1)
        .split("/")
        .filter((seg) => seg !== "page.tsx" && !seg.startsWith("("));
      const rawRoute = "/" + rawSegs.join("/");
      const lastIsParam = rawSegs[rawSegs.length - 1]?.startsWith("[") ?? false;
      const route = routeOf(file) === "/" ? "/" : routeOf(file);
      const expected = lastIsParam && !NOT_RECORDS.has(rawRoute);
      expect(isRecordRoute(route), `${route} (from ${file})`).toBe(expected);
    }
  });
});

describe("record slide-in — the CSS mechanism", () => {
  const slideBlock = () => {
    const css = read("src/app/globals.css");
    const start = css.indexOf("/* Phone record slide-in (Phase 3 #55)");
    expect(start).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf("/* Quotes list at phone width."));
  };

  it("slides from the right on the shared base token, inside the phone + no-preference gate", () => {
    const block = slideBlock();
    expect(block).toContain("@keyframes record-slide-in");
    expect(block).toContain("transform: translateX(64px);");
    expect(block).toContain(
      "@media screen and (max-width: 640px) and (prefers-reduced-motion: no-preference)",
    );
    expect(block).toContain(".content.record-enter {");
    expect(block).toContain(
      "animation: record-slide-in var(--motion-base) var(--motion-ease);",
    );
  });

  it("carries no hard-coded duration — the shared token is the only timing", () => {
    const block = slideBlock();
    const animationLines = block
      .split("\n")
      .filter((line) => line.includes("animation:"));
    expect(animationLines.length).toBe(1);
    expect(animationLines[0]).not.toMatch(/\d\s*(ms|s)\b/);
  });
});

describe("record slide-in — the AppFrame wiring", () => {
  it("marks <main> from the shared matcher, keyed per record route", () => {
    const src = read("src/components/AppFrame.tsx");
    expect(src).toContain('import { isRecordRoute } from "@/lib/record-routes";');
    expect(src).toContain('path && isRecordRoute(path) ? path : "app"');
    expect(src).toContain("key={recordEnterKey}");
    expect(src).toContain('" record-enter"');
    expect(src).toContain('className={`content${');
  });
});
