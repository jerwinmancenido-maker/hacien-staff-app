import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Finding 1659 / Step 5 task 7.2: MASTER motion rule 4 press feedback
// (scale 0.97 on :active, skipped under reduced motion) used to cover only
// .btn, .pill-tab and .filter-chip. It now covers the full census of
// tappable classes in globals.css. This test pins the extended rule on the
// comment-stripped source so a future edit cannot silently drop a class
// from the press treatment or sneak the scale onto an excluded class.
const raw = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

const GAINED = [
  ".btn-link",
  ".quote-tab",
  ".tab",
  ".menu-item",
  ".account-menu-item",
  ".account-menu-trigger",
  ".row-menu-item",
  ".more-menu-item",
  ".home-na-row",
  ".home-ra-row",
  ".home-lk",
  ".home-tax-strip",
  ".notif-item",
  ".top-search-hit",
  ".top-search-see-all",
  ".quote-picker-add",
  ".quote-picker-opt",
  ".copy-btn",
  ".toast-action",
  ".toast-close",
  ".nav-toggle",
  ".sidebar-toggle",
  ".pill-tabs-arrow",
  ".print-collapse-toggle",
  ".contact-inactive-toggle",
  ".settings-nav-link",
  ".nav-item",
  ".tracker-card",
  ".sort-chip",
  ".topbar-icon-btn",
  ".row-menu-btn",
  ".contact-card-add",
  ".view-toggle-btn",
  ".stat-link",
  ".record-card-row.clickable",
  ".record-compact-row.clickable",
  ".record-tile-card.clickable",
];

const ALREADY_HAD = [".btn", ".pill-tab", ".filter-chip"];

// Classes whose base rule already carried a transition: transform must be
// appended to THAT transition (a second transform-only transition in the
// press block would overwrite the colour/background easing).
const MERGED_TRANSITION = [
  ".sort-chip",
  ".topbar-icon-btn",
  ".row-menu-btn",
  ".contact-card-add",
  ".view-toggle-btn",
  ".stat-link",
  ".record-card-row",
  ".record-compact-row",
  ".record-tile-card",
];

const EXCLUDED = [
  ".password-toggle", // transform already carries translateY(-50%) centring
  ".check", // checkbox label — custom checkbox paint owns its visuals
  ".field", // form fields — scale would clip text / shift layout
  ".quote-drawer-backdrop", // full-screen overlay — scale uncovers edges
  ".chip", // non-interactive status badge
  ".pill-tab-chip", // non-interactive badge inside a pill tab
];

describe("press feedback census (finding 1659, task 7.2)", () => {
  it("keeps exactly one scale(0.97) press rule, gated on no-preference", () => {
    expect(css.split("transform: scale(0.97)").length - 1).toBe(1);
    const gate = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    const press = css.indexOf("transform: scale(0.97)");
    expect(gate).toBeGreaterThan(-1);
    expect(press).toBeGreaterThan(gate);
  });

  it("gives every census class the :active press", () => {
    for (const cls of [...ALREADY_HAD, ...GAINED]) {
      expect(css, cls).toContain(`${cls}:active`);
    }
    expect(css).toContain("table.list th button:active");
  });

  it("appends transform to the base transition of classes that already had one", () => {
    for (const cls of MERGED_TRANSITION) {
      const start = css.indexOf(`${cls} {`);
      expect(start, cls).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf("}", start));
      const transition = block.match(/transition: ([^;]+);/);
      expect(transition, cls).not.toBeNull();
      expect(transition?.[1], cls).toContain(
        "transform var(--motion-fast) var(--motion-ease)",
      );
    }
    // .row-menu-item shares its base rule (and transition) with .more-menu-item.
    const shared = css.indexOf(".row-menu-item,\n.more-menu-item {");
    expect(shared).toBeGreaterThan(-1);
    const sharedBlock = css.slice(shared, css.indexOf("}", shared));
    expect(sharedBlock).toContain(
      "transform var(--motion-fast) var(--motion-ease)",
    );
  });

  it("leaves the deliberately excluded classes without a press rule", () => {
    for (const cls of EXCLUDED) {
      expect(css, cls).not.toContain(`${cls}:active`);
    }
  });
});
