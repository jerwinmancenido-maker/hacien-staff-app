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
// .pill-tab joins this list in the #472 fix round (cold-review finding 1):
// its two base transition rules sit LATER than the press block and neither
// carried transform, so the press-block entry was overridden and the scale
// applied instantly. The winning rule is the later B10 rule; the merged
// assertion below anchors on that rule specifically (see the loop).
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
  ".pill-tab",
];

// Simple group: no prior base transition, so the transform transition AND
// the :active half both live in the press block. Cold-review finding 2(a):
// pin the press-block TRANSITION entries themselves — a class that lost
// its transition-list entry while keeping its :active would otherwise
// pass silently (the same failure mode as finding 1). .pill-tab is NOT
// in this group any more: it sits in the press transition list too, but
// its effective transition is the merged B10 rule pinned above.
const SIMPLE_TRANSITION = [
  ".btn",
  ".filter-chip",
  ".btn-link",
  ".quote-tab",
  ".tab",
  ".menu-item",
  ".account-menu-item",
  ".account-menu-trigger",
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
];

const EXCLUDED = [
  ".password-toggle", // transform already carries translateY(-50%) centring
  ".check", // checkbox label — custom checkbox paint owns its visuals
  ".field", // form fields — scale would clip text / shift layout
  ".quote-drawer-backdrop", // full-screen overlay — scale uncovers edges
  ".chip", // non-interactive status badge
  ".pill-tab-chip", // non-interactive badge inside a pill tab
  // Added in the #472 fix round (cold-review finding 2(c)): classes the
  // build excluded in prose but the pin did not name. Each was verified
  // to have no :active rule before being added here.
  ".wh-pick-row", // label-wrapped native input — checkbox family
  ".confirm-zero", // label-wrapped native input — checkbox family
  ".home-chip", // non-interactive status badge
  "table.list tr.clickable", // transforms do not apply to table-row boxes
  ".btn-secondary", // modifier — always rides on .btn, which has the press
  ".btn-danger", // modifier — always rides on .btn, which has the press
  ".contact-link", // inline text link — no box of its own
  "a.link", // inline text link — no box of its own
];

// True when `needle` (a char index into css) sits inside the brace extent
// of SOME @media (prefers-reduced-motion: no-preference) block. Parses
// block extents by brace counting (cold-review finding 2(b): checking
// only that the FIRST no-preference block precedes the scale did not
// prove the scale sits inside any such block).
function insideNoPreferenceBlock(needle: number): boolean {
  const marker = "@media (prefers-reduced-motion: no-preference)";
  let from = 0;
  for (;;) {
    const start = css.indexOf(marker, from);
    if (start === -1) return false;
    const open = css.indexOf("{", start);
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) return false;
    if (needle > open && needle < end) return true;
    from = end + 1;
  }
}

describe("press feedback census (finding 1659, task 7.2)", () => {
  it("keeps exactly one scale(0.97) press rule, gated on no-preference", () => {
    expect(css.split("transform: scale(0.97)").length - 1).toBe(1);
    const gate = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    const press = css.indexOf("transform: scale(0.97)");
    expect(gate).toBeGreaterThan(-1);
    expect(press).toBeGreaterThan(gate);
    // Finding 2(b): the scale must sit INSIDE a no-preference block's
    // brace extent, not merely somewhere after the first one opens.
    expect(insideNoPreferenceBlock(press)).toBe(true);
  });

  it("gives every census class the :active press", () => {
    for (const cls of [...ALREADY_HAD, ...GAINED]) {
      expect(css, cls).toContain(`${cls}:active`);
    }
    expect(css).toContain("table.list th button:active");
  });

  it("pins the press-block transition entries for the simple group", () => {
    const tIdx = css.indexOf(
      "transition: transform var(--motion-fast) var(--motion-ease);",
    );
    expect(tIdx).toBeGreaterThan(-1);
    const open = css.lastIndexOf("{", tIdx);
    const mediaIdx = css.lastIndexOf(
      "@media (prefers-reduced-motion: no-preference)",
      open,
    );
    expect(mediaIdx).toBeGreaterThan(-1);
    const mediaOpen = css.indexOf("{", mediaIdx);
    const entries = css
      .slice(mediaOpen + 1, open)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const cls of SIMPLE_TRANSITION) {
      expect(entries, cls).toContain(cls);
    }
    expect(entries).toContain("table.list th button");
  });

  it("appends transform to the base transition of classes that already had one", () => {
    for (const cls of MERGED_TRANSITION) {
      let start: number;
      if (cls === ".pill-tab") {
        // .pill-tab's WINNING transition is the later B10 rule (its
        // background-color transition), not the main base rule and not
        // the compound-selector rules that also end in `.pill-tab {`.
        // Anchor on the B10 transition value and take the rule start
        // immediately before it.
        const anchor = css.indexOf(
          "transition: background-color var(--motion-base) var(--motion-ease), color var(--motion-base) var(--motion-ease)",
        );
        expect(anchor, cls).toBeGreaterThan(-1);
        start = css.lastIndexOf(`${cls} {`, anchor);
      } else {
        start = css.indexOf(`${cls} {`);
      }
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

  it("keeps the Actions trigger pressable inside clickable rows (fix round 2)", () => {
    // Scenario hunt on #472: a held press on .row-menu-btn inside a
    // clickable row navigated into the record instead of opening the
    // menu — :active matches ancestors, so the row scaled too, and the
    // row's scale carried the right-edge trigger out from under the
    // stationary pointer onto the stretched link. The shipped fix: the
    // trigger presses with a background change (no transform) inside
    // the clickable row forms, and the row's own scale is suppressed
    // while a [data-no-row-click] control inside it is pressed.
    for (const row of [
      ".record-card-row",
      ".record-compact-row",
      ".record-tile-card",
    ]) {
      expect(css, row).toContain(`${row}.clickable .row-menu-btn:active`);
      expect(css, row).toContain(
        `${row}.clickable:has([data-no-row-click]:active):active`,
      );
    }
    const btnStart = css.indexOf(
      ".record-card-row.clickable .row-menu-btn:active",
    );
    expect(btnStart).toBeGreaterThan(-1);
    const btnBlock = css.slice(btnStart, css.indexOf("}", btnStart));
    expect(btnBlock).toContain("transform: none");
    expect(btnBlock).toContain("background:");
    const rowStart = css.indexOf(
      ".record-card-row.clickable:has([data-no-row-click]:active):active",
    );
    expect(rowStart).toBeGreaterThan(-1);
    const rowBlock = css.slice(rowStart, css.indexOf("}", rowStart));
    expect(rowBlock).toContain("transform: none");
  });

  it("leaves the deliberately excluded classes without a press rule", () => {
    for (const cls of EXCLUDED) {
      expect(css, cls).not.toContain(`${cls}:active`);
    }
  });
});
