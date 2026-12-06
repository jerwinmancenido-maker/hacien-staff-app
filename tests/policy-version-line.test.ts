// Finding 1644 (Step 5 task 5.1): the policy version line printed at the
// foot of quote / SO / packing-list prints named "Terms of Sale v1.1"
// while the terms block printed above it on the same page is the v3
// block (src/lib/print/terms-block.ts, sourced from
// quote-so-terms-block-v3.md, lawyer & CPA sign-off 2026-11-06).
// These pins tie the line — and the settings seed default that feeds it —
// to the terms block's own declared version constant, so the two cannot
// drift silently again. The v3.1 lock landed on 2026-12-06, on the
// retained lawyer's confirmation of the v3.1 text as-is: the line now
// prints v3.1, and the bare v3 line must not come back.

import { describe, expect, it } from "vitest";
import { POLICIES_DISPLAY_HOST, POLICY_VERSION_LINE } from "@/lib/print/policies";
import { TERMS_OF_SALE_VERSION } from "@/lib/print/terms-block";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";

describe("policy version line names the printed blocks' versions (1644)", () => {
  it("the terms block declares its printed version as a constant", () => {
    // Sourced from quote-so-terms-block-v3.md; the printed lock is
    // v3.1 (retained lawyer's confirmation, 2026-12-06).
    expect(TERMS_OF_SALE_VERSION).toBe("v3.1");
  });

  it("the version line's Terms segment equals the terms block's version", () => {
    expect(POLICY_VERSION_LINE).toContain(`Terms of Sale ${TERMS_OF_SALE_VERSION} ·`);
    expect(POLICY_VERSION_LINE).not.toContain("Terms of Sale v1.1");
  });

  it("the settings seed default is the same line (seed cannot drift from the constant)", () => {
    expect(DEFAULT_SETTINGS.identity.policyVersionLine).toBe(POLICY_VERSION_LINE);
  });

  it("the line still ends at the policies host it points to", () => {
    expect(POLICY_VERSION_LINE.endsWith(POLICIES_DISPLAY_HOST)).toBe(true);
  });

  it("v3.1 is the locked printed version (lawyer confirmation 2026-12-06)", () => {
    expect(TERMS_OF_SALE_VERSION).toBe("v3.1");
    expect(POLICY_VERSION_LINE).toContain("Terms of Sale v3.1 ·");
    expect(POLICY_VERSION_LINE).not.toContain("Terms of Sale v3 ·");
    expect(DEFAULT_SETTINGS.identity.policyVersionLine).toBe(POLICY_VERSION_LINE);
  });
});
