import { describe, expect, it } from "vitest";
import { maskTin } from "@/lib/tin-mask";
import { maskBankAccountNumber } from "@/lib/bank-mask";

// Finding 162 / task 7.16: customer TINs on list/index surfaces are masked
// with the app's existing sensitive-number treatment (bank last-4 shape).
describe("maskTin (finding 162)", () => {
  it("masks a full PH TIN (000-000-000-00000) to bullet prefix + last 4 only", () => {
    expect(maskTin("010-123-456-00001")).toBe("•••• 0001");
  });

  it("masks an undashed TIN the same way", () => {
    expect(maskTin("010123456789")).toBe("•••• 6789");
  });

  it("never leaks any leading TIN segment", () => {
    const masked = maskTin("010-123-456-00001");
    expect(masked).not.toContain("010");
    expect(masked).not.toContain("123");
    expect(masked).not.toContain("456");
    expect(masked).not.toContain("-");
  });

  it("uses exactly the bank masking shape for the same tail", () => {
    expect(maskTin("010-123-456-00001")).toBe(maskBankAccountNumber("010-123-456-00001"));
  });

  it("empty / missing TIN renders as empty (callers keep their existing fallback)", () => {
    expect(maskTin(null)).toBe("");
    expect(maskTin(undefined)).toBe("");
    expect(maskTin("")).toBe("");
    expect(maskTin("   ")).toBe("");
  });

  it("is idempotent on an already-masked value", () => {
    expect(maskTin("•••• 0001")).toBe("•••• 0001");
    expect(maskTin(maskTin("010-123-456-00001"))).toBe("•••• 0001");
  });

  it("short values show only themselves as the tail, like the bank mask", () => {
    expect(maskTin("42")).toBe("•••• 42");
  });
});
