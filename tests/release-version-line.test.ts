import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_RELEASE } from "@/lib/release";

// Release 22 clarity pack (improvement plan §6.1): the running release
// number was visible nowhere in the app. The one-line constant in
// src/lib/release.ts is the runtime source (not package.json, whose
// version is 0.1.0 and has never carried the release number), and the
// sidebar assembled in src/app/(app)/layout.tsx renders it at the
// sidebar bottom in the existing muted footer style. These tests pin
// both halves so the line cannot silently disappear or drift.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("app version line — Release 22 clarity pack (§6.1)", () => {
  it("exposes the release constant as a positive integer", () => {
    expect(APP_RELEASE).toBe(23);
    expect(Number.isInteger(APP_RELEASE)).toBe(true);
    expect(APP_RELEASE).toBeGreaterThan(0);
  });

  it("keeps the constant as the one-line source in src/lib/release.ts", () => {
    const src = read("src/lib/release.ts");
    expect(src).toContain("export const APP_RELEASE = 23");
  });

  it("renders the version line at the sidebar bottom in the layout", () => {
    const layout = read("src/app/(app)/layout.tsx");
    expect(layout).toContain('import { APP_RELEASE } from "@/lib/release";');
    expect(layout).toContain("HACIEN Staff · Release {APP_RELEASE}");
    // The line sits after the sidebar user-row (the sidebar bottom),
    // in the existing muted small footer style.
    const userRowAt = layout.indexOf('className="user-row"');
    const lineAt = layout.indexOf("HACIEN Staff · Release {APP_RELEASE}");
    expect(userRowAt).toBeGreaterThan(-1);
    expect(lineAt).toBeGreaterThan(userRowAt);
    expect(layout.slice(lineAt - 120, lineAt)).toContain('className="small muted"');
  });
});
