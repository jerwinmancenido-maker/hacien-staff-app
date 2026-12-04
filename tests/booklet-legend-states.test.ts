import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Finding 193 (Step 5 task 8.1): the booklet grid rendered all 500 slots
// with the legend only AFTER the grid, and the Voided (#fce8e6) vs Spoiled
// (#fee2e2) fills were near-identical pinks — both line-through — so the
// two "kept" states could not be told apart at a glance. The fix renders
// the legend BEFORE the grid and separates the states by more than colour:
// voided stays a flat pale-rose fill with the number struck through, while
// spoiled gets a calm amber diagonal hatch and NO strike-through. The
// legend swatches reuse the same classes, so the key shows the same cue.
// These tests pin both halves so neither can silently regress.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const cssRule = (css: string, selector: string) => {
  const m = css.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`));
  return m?.[1] ?? "";
};

describe("booklet legend + voided/spoiled distinction — finding 193", () => {
  const page = read("src/app/(app)/billing/booklet/page.tsx");
  const css = read("src/app/globals.css");

  it("renders the legend before the grid", () => {
    const legendAt = page.indexOf("booklet-legend");
    const gridAt = page.indexOf("booklet-grid");
    expect(legendAt).toBeGreaterThan(-1);
    expect(gridAt).toBeGreaterThan(-1);
    expect(legendAt).toBeLessThan(gridAt);
  });

  it("keeps all four states in the legend", () => {
    const legend = page.slice(page.indexOf("booklet-legend"));
    for (const cls of ["booklet-free", "booklet-used", "booklet-voided", "booklet-spoiled"]) {
      expect(legend).toContain(`booklet-swatch ${cls}`);
    }
    expect(legend).toContain("Voided (kept)");
    expect(legend).toContain("Spoiled (kept)");
  });

  it("names the distinguishing cue in the legend labels", () => {
    const legend = page.slice(page.indexOf("booklet-legend"));
    expect(legend).toContain("struck through");
    expect(legend).toContain("hatched");
  });

  it("voided stays flat rose with a struck-through number", () => {
    const rule = cssRule(css, ".booklet-voided");
    expect(rule).toContain("background: #fce8e6");
    expect(rule).toContain("text-decoration: line-through");
    expect(rule).not.toContain("repeating-linear-gradient");
  });

  it("the voided strike also reaches linked cells (voided numbers render as links)", () => {
    expect(cssRule(css, ".booklet-voided a")).toContain("text-decoration: line-through");
  });

  it("spoiled is hatched amber with no strike-through — not a second pink", () => {
    const rule = cssRule(css, ".booklet-spoiled");
    expect(rule).toContain("repeating-linear-gradient(45deg");
    expect(rule).toContain("#fef3c7");
    expect(rule).not.toContain("line-through");
    expect(rule).not.toContain("#fee2e2");
    expect(rule).not.toContain("#fce8e6");
  });
});
