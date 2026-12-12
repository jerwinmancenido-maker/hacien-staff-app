// PR-D (finding 1703) — PO detail supplier TIN masking, on digits.
// The dedicated digit mask strips non-digits and shows the last four
// digits; fewer than five digits renders fully masked, never partly in
// clear; a value with no digits renders nothing (no mask artefact).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { maskTinDigits, tinHasDigits } from "../src/lib/tin-mask";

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

describe("tinHasDigits (the shared blank-TIN test, PR-D fix round)", () => {
  // One definition of "no TIN on file", shared by the digit mask above and
  // the 119 missing-TIN worksheet warning: a value with no digits at all —
  // blank, punctuation-only, or a typed placeholder — is no TIN, however it
  // is stored. TIN saves take the raw form string unnormalized, so junk
  // values like "---" and "N/A" are storable today and must count as blank.
  it("counts any digit-bearing value as a TIN on file", () => {
    expect(tinHasDigits("010-123-456-00001")).toBe(true);
    expect(tinHasDigits("01012345600001")).toBe(true);
    expect(tinHasDigits("0")).toBe(true);
    expect(tinHasDigits("42")).toBe(true);
  });

  it("counts digit-free junk as blank", () => {
    expect(tinHasDigits("---")).toBe(false);
    expect(tinHasDigits("N/A")).toBe(false);
    expect(tinHasDigits("none")).toBe(false);
    expect(tinHasDigits(" - – — ")).toBe(false);
  });

  it("counts empty and missing values as blank", () => {
    expect(tinHasDigits(null)).toBe(false);
    expect(tinHasDigits(undefined)).toBe(false);
    expect(tinHasDigits("")).toBe(false);
    expect(tinHasDigits("   ")).toBe(false);
  });

  it("agrees with the mask on the junk shapes", () => {
    // Where the mask renders nothing, the value is blank; where the mask
    // renders a mask, digits are on file.
    for (const v of ["---", "N/A", "none", "", "   "]) {
      expect(maskTinDigits(v)).toBe("");
      expect(tinHasDigits(v)).toBe(false);
    }
    for (const v of ["010-123-456-00001", "42", "7"]) {
      expect(maskTinDigits(v)).not.toBe("");
      expect(tinHasDigits(v)).toBe(true);
    }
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
