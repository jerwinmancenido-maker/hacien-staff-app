import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Release 22 B1 — findings 1668 (Major) + 1654 residual band.
// 1668: on Customers at 390px the first card row's ⋯ dropdown opened at
// x −80 → 42 (trigger at x 10–42, anchored right: 0) — most of the menu
// off-screen; where it overlapped the next row, elementFromPoint over
// the overlap returned the NEXT row's elements, and a click on
// "Add contact" navigated to the wrong customer.
// 1654 residual: the record-page Actions menu was clamped only inside
// the max-width:640px block (PR #450); at 700px it still opened
// off-screen (left = −85).
//
// Fix shape (improvement plan §4 Class A): ONE mechanism —
//  (1) useViewportClamp: every dropdown menu (RowMenu, MoreMenu,
//      ActionsMenu) measures its box on open and shifts it inside the
//      viewport at every width (no breakpoint scoping);
//  (2) globals.css: the row/card containing an open menu is raised
//      (z-index 60 via :has) so the open menu owns its clicks over
//      following rows, at every width.
// Geometry is proven by the task's before/after bounding-box +
// elementFromPoint measurements (PR body census table); these pins
// hold the mechanism's shape against silent removal.
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const hook = readFileSync(
  join(process.cwd(), "src/components/useViewportClamp.ts"),
  "utf8",
);
const rowMenu = readFileSync(
  join(process.cwd(), "src/components/RowMenu.tsx"),
  "utf8",
);
const moreMenu = readFileSync(
  join(process.cwd(), "src/components/MoreMenu.tsx"),
  "utf8",
);
const actionsMenu = readFileSync(
  join(process.cwd(), "src/components/docs/ActionsMenu.tsx"),
  "utf8",
);

describe("menu viewport clamp — one shared mechanism", () => {
  it("the clamp hook measures the open menu and shifts it inside the viewport", () => {
    expect(hook).toContain("getBoundingClientRect");
    expect(hook).toContain("window.innerWidth");
    expect(hook).toContain("translateX");
    // Width-independent: the hook contains no breakpoint condition.
    expect(hook).not.toContain("640");
    expect(hook).not.toContain("matchMedia");
  });

  it("re-applies the clamp on scroll in the capture phase (F2)", () => {
    // A horizontal scroll of an ancestor container (e.g. .table-wrap)
    // moves the open menu without resizing the window; the stored
    // translateX would be stale without a scroll listener. Capture
    // phase is required: ancestor-container scrolls do not bubble.
    expect(hook).toContain('window.addEventListener("scroll", apply, true)');
    expect(hook).toContain('window.removeEventListener("scroll", apply, true)');
  });

  it("all three menu components use the clamp on their dropdown", () => {
    expect(rowMenu).toContain("useViewportClamp");
    expect(rowMenu).toContain("ref={dropdownRef}");
    expect(moreMenu).toContain("useViewportClamp");
    expect(moreMenu).toContain("ref={dropdownRef}");
    expect(actionsMenu).toContain("useViewportClamp");
    expect(actionsMenu).toContain("ref={dropdownRef}");
  });
});

describe("menu click ownership — open menu sits above following rows", () => {
  it("raises every row/card family that can contain an open row menu", () => {
    for (const sel of [
      ".record-card-row:has(.row-menu-dropdown)",
      ".record-compact-row:has(.row-menu-dropdown)",
      ".record-tile-card:has(.row-menu-dropdown)",
      ".contact-card:has(.row-menu-dropdown)",
    ]) {
      expect(css).toContain(sel);
    }
    expect(css).toContain(".menu-wrap:has(.menu)");
    expect(css).toMatch(
      /\.menu-wrap:has\(\.menu\) \{\s+position: relative;\s+z-index: 60;/,
    );
  });

  it("raises the same row/card families for an open MoreMenu dropdown (F1)", () => {
    for (const sel of [
      ".record-card-row:has(.more-menu-dropdown)",
      ".record-compact-row:has(.more-menu-dropdown)",
      ".record-tile-card:has(.more-menu-dropdown)",
      ".contact-card:has(.more-menu-dropdown)",
      "tr:has(.more-menu-dropdown)",
      ".more-menu:has(.more-menu-dropdown)",
    ]) {
      expect(css).toContain(sel);
    }
  });
});
