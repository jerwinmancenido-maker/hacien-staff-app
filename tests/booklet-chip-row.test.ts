import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Finding 1661 (Step 5 task 7.7): at 390px the booklet page's doc-type
// chip row sliced the third chip ("Collection Re…") mid-word — the row
// was a no-wrap flex row, so the CR chip ran off the right edge with no
// scroll affordance. The fix wraps the row, matching the app's other
// chip rows (the sales-orders filter chips live in .toolbar, which is
// flex-wrap: wrap in globals.css). These tests pin the wrap so the row
// cannot silently return to the slicing no-wrap shape.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("booklet doc-type chip row — finding 1661", () => {
  const src = read("src/app/(app)/billing/booklet/page.tsx");

  it("renders all three doc-type chips with their full labels", () => {
    expect(src).toContain('{ key: "SI", label: "Sales Invoice (SI)" }');
    expect(src).toContain('{ key: "DR", label: "Delivery Receipt (DR)" }');
    expect(src).toContain('{ key: "CR", label: "Collection Receipt (CR)" }');
  });

  it("wraps the chip row instead of letting the last chip slice off-screen", () => {
    expect(src).toContain(
      '<div className="tabs" style={{ marginBottom: 16, display: "flex", gap: 8, flexWrap: "wrap" }}>',
    );
  });

  it("keeps the chips as full pill buttons (no label shortening)", () => {
    expect(src).toContain('className={`btn ${active ? "btn-primary" : "btn-secondary"}`}');
    expect(src).not.toContain("Collection Re…");
  });
});
