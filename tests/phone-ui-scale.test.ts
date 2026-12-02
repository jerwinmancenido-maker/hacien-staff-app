import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Phone view (screen ≤640px) is 65% of the desktop GEOMETRY lengths.
 * Desktop and tablet keep scale 1. 1px hairlines are not scaled.
 * Text does not shrink (Phase 3 #58): font-size reads --ui-text-scale
 * (1 at every width), body text is pinned to 13px on a phone, and the
 * smallest text is floored at 11px. Tap targets floor at 32px visible
 * with a 40px invisible tap overlay (#59).
 */
describe("phone UI scale", () => {
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

  it("defaults to scale 1 and drops to 0.65 only on a phone screen", () => {
    expect(css).toMatch(/:root\s*\{[^}]*--ui-scale:\s*1;/);
    const phone = css.match(/@media screen and \(max-width:\s*640px\)\s*\{([\s\S]*?)\n\}/);
    expect(phone?.[1]).toMatch(/--ui-scale:\s*0\.65;/);
    expect(css).not.toMatch(/zoom\s*:/);
    // No transform-scaling of the UI itself. Three allowed exceptions,
    // all motion-spec animation rather than layout scaling: per-element
    // :active press feedback (rule 4: scale 0.97), the picker popover
    // entrance (@keyframes picker-in: grows from 0.95 at its trigger),
    // and the notification badge pop (@keyframes notif-badge-pop:
    // scale 1 → 1.3 → 1, locked plan item #49 — the badge bump IS the
    // unread-count bump). Strip all three before the blanket check.
    const withoutPressFeedback = css
      .replace(/[^{}]*:active\s*\{[^}]*\}/g, "")
      .replace(/@keyframes picker-in \{[\s\S]*?\n\}/, "")
      .replace(/@keyframes notif-badge-pop \{[\s\S]*?\n\}/, "");
    expect(withoutPressFeedback).not.toMatch(/transform\s*:\s*scale\(/);
  });

  it("scales shared lengths with the variable and leaves 1px borders", () => {
    expect(css).toMatch(/html,\s*body\s*\{[^}]*font-size:\s*calc\(14px \* var\(--ui-text-scale, 1\)\);/);
    expect(css).toMatch(/\.btn\s*\{[^}]*height:\s*calc\(36px \* var\(--ui-scale, 1\)\);/);
    expect(css).toMatch(/\.table-wrap table\.list\s*\{[^}]*min-width:\s*min\(calc\(640px \* var\(--ui-scale, 1\)\),\s*100%\);/);
    expect(css).toMatch(/\.card\s*\{[^}]*border:\s*1px solid var\(--border\);/);
  });

  it("does not rewrite media-query breakpoints into the scale variable", () => {
    const preludes = css.match(/@media[^{]*\{/g) ?? [];
    for (const prelude of preludes) {
      expect(prelude).not.toContain("ui-scale");
      expect(prelude).not.toContain("calc(");
    }
    expect(css).toContain("@media (max-width: 640px)");
    expect(css).toContain("@media (max-width: 768px)");
  });

  it("keeps phone tap targets and iOS field text at a fixed floor", () => {
    const phone = css.slice(css.indexOf("@media screen and (max-width: 640px)"));
    expect(phone).toMatch(/font-size:\s*16px !important;/);
    expect(phone).toMatch(/min-height:\s*32px;/);
    // Finding 1109: the quote editor grid .quote-fg stacks under the same
    // rule as .form-grid on a phone — it was the one editor grid that kept
    // two columns, clipping its Customer and Business values mid-word.
    expect(phone).toMatch(/\.form-grid,\s*\n\s*\.quote-fg\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(phone).toMatch(/\.page-header \.actions[^}]*flex-wrap:\s*wrap;/);
    expect(phone).toMatch(/\.content,\s*\n\s*\.content:has\(\.home-dashboard\)[\s\S]*padding:\s*8px 0 16px;/);
    expect(phone).toMatch(/\.card \.table-wrap[\s\S]*background:\s*transparent;/);
    expect(phone).toMatch(/\.home-kps,\s*\n\s*\.home-pipeline-phone[\s\S]*border-top:\s*1px solid var\(--border\);/);
  });

  it("keeps phone text at desktop sizes with a 13px body and an 11px floor (#58)", () => {
    expect(css).toMatch(/:root\s*\{[^}]*--ui-text-scale:\s*1;/);
    // No width sets the text scale below 1: text never shrinks.
    expect(css).not.toMatch(/--ui-text-scale:\s*0\./);
    const phone = css.slice(css.indexOf("@media screen and (max-width: 640px)"));
    // Body text pinned to 13px on a phone.
    expect(phone).toMatch(/html,\s*\n\s*body\s*\{\s*font-size:\s*13px;/);
    // The sub-11px census classes are floored to 11px.
    expect(phone).toMatch(/\.wh-internal-panel-label\s*\{\s*font-size:\s*11px;/);
    expect(phone).toMatch(/\.kbd-shortcut\s*\{\s*line-height:\s*14px;/);
  });

  it("floors the phone tap area at 40px through an invisible overlay (#59)", () => {
    const phone = css.slice(css.indexOf("@media screen and (max-width: 640px)"));
    // The B22 pattern, generalised: a centred 40px ::after on the same
    // selector family the 32px visible floor uses.
    expect(phone).toMatch(/body \.btn:not\(\[aria-busy="true"\]\)::after/);
    expect(phone).toMatch(/body \.topbar-icon-btn:not\(\[aria-busy="true"\]\)::after/);
    expect(phone).toMatch(/height:\s*40px;\s*\n\s*transform:\s*translateY\(-50%\);/);
    // The visible floor is unchanged: boxes still floor at 32px.
    expect(phone).toMatch(/min-height:\s*32px;/);
  });
});
