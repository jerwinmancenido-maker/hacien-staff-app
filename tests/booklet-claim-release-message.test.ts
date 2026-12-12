/**
 * PR-H: the claim-release success-message seam. The release service
 * returns the number's classification; the billing action carries it
 * on FormState.releasedNumberStatus; ReleaseClaimForm renders
 * releasedNumberStatusText for it (the old static free-to-claim
 * sentence is gone). These pins hold the mapping the action applies
 * and the two exact sentences.
 */
import { describe, expect, it } from "vitest";
import { releasedNumberStatusText, type ReleasedNumberStatus } from "@/lib/billing/booklet";

// The mapping src/app/(app)/billing/actions.ts applies to the
// service result: claimable -> "claimable", else "voided-spoiled".
const statusOf = (claimable: boolean): ReleasedNumberStatus =>
  claimable ? "claimable" : "voided-spoiled";

describe("claim-release success message (PR-H seam)", () => {
  it("ordinary released case: the number is free to be claimed again", () => {
    expect(releasedNumberStatusText(statusOf(true))).toBe(
      "Released. The number is free to be claimed again.",
    );
  });

  it("voided-spoiled case: the number stays marked voided/spoiled", () => {
    expect(releasedNumberStatusText(statusOf(false))).toBe(
      "Released. The number stays marked voided/spoiled and cannot be claimed again.",
    );
  });

  it("the two sentences are distinct — no success state can show the wrong truth", () => {
    expect(releasedNumberStatusText("claimable")).not.toBe(
      releasedNumberStatusText("voided-spoiled"),
    );
  });
});
