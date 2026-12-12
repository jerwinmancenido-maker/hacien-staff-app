// PR-D (finding 1703) — PO detail supplier TIN masking, on digits.
// The dedicated digit mask strips non-digits and shows the last four
// digits; fewer than five digits renders fully masked, never partly in
// clear; a value with no digits renders nothing (no mask artefact).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { maskTinDigits } from "../src/lib/tin-mask";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

describe("maskTinDigits (finding 1703)", () => {
  it("masks a dashed TIN on its digits, showing the last four digits", () => {
    expect(maskTinDigits("010-123-456-00001")).toBe("•••• 0001");
  });

  it("masks plain digit strings the same way", () => {
    expect(maskTinDigits("01012345600001")).toBe("•••• 0001");
    expect(maskTinDigits("12345")).toBe("•••• 2345");
  });

  it("renders a sub-five-digit TIN fully masked, never partly in clear", () => {
    expect(maskTinDigits("1234")).toBe("••••");
    expect(maskTinDigits("42")).toBe("••••");
    expect(maskTinDigits("7")).toBe("••••");
    expect(maskTinDigits("42")).not.toContain("42");
  });

  it("renders nothing when there is no TIN or no digits at all", () => {
    expect(maskTinDigits(null)).toBe("");
    expect(maskTinDigits(undefined)).toBe("");
    expect(maskTinDigits("")).toBe("");
    expect(maskTinDigits("   ")).toBe("");
    expect(maskTinDigits("N/A")).toBe("");
  });

  it("never leaks the body of the TIN", () => {
    const masked = maskTinDigits("010-123-456-00001");
    expect(masked).not.toContain("010-123-456");
    expect(masked).not.toContain("010123456");
  });

  it("passes an already-masked value through unchanged", () => {
    expect(maskTinDigits("•••• 0001")).toBe("•••• 0001");
  });
});

describe("PO detail page wiring (finding 1703)", () => {
  const page = read("src/app/(app)/purchase-orders/[id]/page.tsx");

  it("masks the supplier TIN through the digit helper", () => {
    expect(page).toContain("maskTinDigits(po.supplier.tin)");
  });

  it("never renders the raw supplier TIN", () => {
    expect(page).not.toContain("TIN {po.supplier.tin}");
  });

  it("keeps the full TIN on the PO print path (print output unchanged)", () => {
    const printViews = read("src/lib/print/views.ts");
    expect(printViews).toContain("tin: po.supplier.tin");
  });
});
