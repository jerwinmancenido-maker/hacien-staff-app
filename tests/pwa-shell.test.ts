import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Phase 3 #63 + #60 (P3-D): the installable-app shell and the Deep
// Navy title bar. The manifest already existed (settings-served route,
// Company Profile slice 4); this slice adds the maskable icon, the
// push-carrier service worker, its registration, and moves the title
// bar to Deep Navy #0A1C42. These tests pin the three fences:
//   1. #0A1C42 exists ONLY as the manifest theme_color and the meta
//      theme-color — never in a stylesheet, component, or token.
//   2. The worker stores nothing and intercepts nothing (no fetch
//      handler, no Cache Storage) — push carrier only.
//   3. Every icon the manifest names exists at its declared size.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const NAVY_FILES = ["src/app/layout.tsx", "src/app/site.webmanifest/route.ts"];

function textFilesUnder(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx|css|svg|js|mjs|json)$/.test(entry.name)) out.push(path);
    }
  };
  walk(join(process.cwd(), rel));
  return out.map((p) => p.slice(process.cwd().length + 1).split("\\").join("/"));
}

function pngSize(rel: string): { width: number; height: number } {
  const buf = readFileSync(join(process.cwd(), rel));
  // PNG IHDR: width/height are big-endian uint32 at bytes 16 and 20.
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("Deep Navy fence (#60)", () => {
  const files = [...textFilesUnder("src"), ...textFilesUnder("public")];
  const hexHits = files.filter((f) => /0a1c42/i.test(read(f)));
  const rgbHits = files.filter((f) => /10\s*,\s*28\s*,\s*66/.test(read(f)));

  it("the hex lives in exactly the manifest route and the root layout", () => {
    expect(hexHits.sort()).toEqual([...NAVY_FILES].sort());
  });

  it("the rgb form appears in no file the hex is not already fenced to", () => {
    for (const f of rgbHits) expect(NAVY_FILES, f).toContain(f);
  });

  it("no stylesheet carries the colour (globals.css named explicitly)", () => {
    expect(read("src/app/globals.css")).not.toMatch(/0a1c42/i);
    expect(read("src/app/globals.css")).not.toMatch(/10\s*,\s*28\s*,\s*66/);
  });

  it("both theme spots carry Deep Navy, and the old ink is gone from them", () => {
    expect(read("src/app/layout.tsx")).toContain('themeColor: "#0A1C42"');
    expect(read("src/app/layout.tsx")).not.toContain('themeColor: "#0A0A0A"');
    expect(read("src/app/site.webmanifest/route.ts")).toContain('theme_color: "#0A1C42"');
    expect(read("src/app/site.webmanifest/route.ts")).not.toContain('theme_color: "#0A0A0A"');
  });
});

describe("installable manifest (#63)", () => {
  const route = read("src/app/site.webmanifest/route.ts");

  it("stays a standalone app launched at / with the settings-fed names", () => {
    expect(route).toContain('display: "standalone"');
    expect(route).toContain('start_url: "/"');
    expect(route).toContain("short_name: identity.shortName");
    expect(read("src/app/layout.tsx")).toContain('manifest: "/site.webmanifest"');
  });

  it("names the 192, 512 and maskable icons, each present at its declared size", () => {
    for (const src of ["/brand/icon-192.png", "/brand/icon-512.png", "/brand/icon-maskable-512.png"]) {
      expect(route, src).toContain(`src: "${src}"`);
    }
    expect(route).toContain('purpose: "maskable"');
    expect(pngSize("public/brand/icon-192.png")).toEqual({ width: 192, height: 192 });
    expect(pngSize("public/brand/icon-512.png")).toEqual({ width: 512, height: 512 });
    expect(pngSize("public/brand/icon-dark-512.png")).toEqual({ width: 512, height: 512 });
    expect(pngSize("public/brand/icon-maskable-512.png")).toEqual({ width: 512, height: 512 });
  });

  it("the maskable icon is the same brand mark, scaled inside the safe zone", () => {
    const svg = read("public/brand/icon-maskable.svg");
    expect(svg).toContain('fill="#0A0A0A"'); // the ink glyph, unchanged
    expect(svg).toContain('fill="#2563EB"'); // the brand-blue square, unchanged
    expect(svg).toContain("scale(0.85)"); // pulled inside the maskable safe zone
  });
});

describe("push-carrier service worker (#63)", () => {
  const sw = read("public/sw.js");

  it("listens for push and notification clicks only", () => {
    expect(sw).toContain('addEventListener("push"');
    expect(sw).toContain('addEventListener("notificationclick"');
  });

  it("stores nothing and intercepts nothing", () => {
    expect(sw).not.toContain("caches.");
    expect(sw).not.toContain("respondWith");
    expect(sw).not.toMatch(/addEventListener\(\s*["']fetch["']/);
    expect(sw).not.toMatch(/addEventListener\(\s*["']install["']/);
  });

  it("is registered failure-silently from the root layout", () => {
    const registrar = read("src/components/ServiceWorkerRegister.tsx");
    expect(registrar).toContain('"serviceWorker" in navigator');
    expect(registrar).toContain('register("/sw.js")');
    expect(registrar).toContain(".catch(");
    expect(read("src/app/layout.tsx")).toContain("<ServiceWorkerRegister />");
  });

  it("is a public asset, so update checks survive an expired session", () => {
    expect(read("src/proxy.ts")).toContain('"/sw.js"');
  });
});
