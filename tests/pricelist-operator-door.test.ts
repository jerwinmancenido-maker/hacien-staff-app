// Pricelist operator door (Release 35) — the decision-file module's
// pure pins: §5.1's file rails, §5.2's shape validation (one test per
// violation class), and §4.1/§5.3's canonical carriage (the review
// action re-derives the digest from exactly this string). Action- and
// page-level behaviour lives in tests/db/pricelist-operator-door.db.test.ts.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalDecisions, decisionsDigest, type ApplyDecisions } from "@/lib/pricelist/apply";
import {
  canonicalCarriage,
  carriageDigest,
  countDecisions,
  decisionEntryViolation,
  decisionsFromCanonical,
  isReadableReviewSegment,
  PHASE_B_REVIEW_RECORDED_MESSAGE,
  readDecisionFile,
  readOperateJournal,
  reviewSegmentCounts,
  validateDecisionSet,
} from "@/lib/pricelist/decision-file";

const good: ApplyDecisions = {
  rows: [
    { rowId: "row-b", action: "apply", attachToItemId: "item-1" },
    { rowId: "row-a", action: "skip" },
    { rowId: "row-c", action: "apply", createItem: { unit: "pc", kind: "GOODS", name: "Widget", brand: "Canon" }, firm: true },
  ],
};

describe("validateDecisionSet — §5.2 shape classes", () => {
  it("a well-formed set passes untouched (deep-equal)", () => {
    const out = validateDecisionSet(JSON.parse(JSON.stringify(good)));
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.decisions).toEqual(good);
  });

  it("a non-object top level refuses", () => {
    expect(validateDecisionSet([1, 2]).ok).toBe(false);
    expect(validateDecisionSet("rows").ok).toBe(false);
    expect(validateDecisionSet(null).ok).toBe(false);
  });

  it("a missing or non-array rows refuses", () => {
    expect(validateDecisionSet({}).ok).toBe(false);
    expect(validateDecisionSet({ rows: "x" }).ok).toBe(false);
  });

  it("an entry that is not an object refuses, naming its position", () => {
    const out = validateDecisionSet({ rows: [{ rowId: "r1", action: "skip" }, "nope"] });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain("Row 2");
  });

  it("a numeric rowId refuses, naming its position", () => {
    const out = validateDecisionSet({ rows: [{ rowId: "r1", action: "skip" }, { rowId: 42, action: "apply" }] });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain("Row 2");
      expect(out.message).toContain("rowId");
    }
  });

  it("an action outside the enum refuses", () => {
    const out = validateDecisionSet({ rows: [{ rowId: "r1", action: "hold" }] });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain('"apply" or "skip"');
  });

  it("a non-string attachToItemId refuses", () => {
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", attachToItemId: 7 }] }).ok).toBe(false);
  });

  it("a createItem that is not an object refuses", () => {
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: "pc" }] }).ok).toBe(false);
  });

  it("a createItem with a missing, empty or non-string unit refuses", () => {
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: {} }] }).ok).toBe(false);
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: { unit: "" } }] }).ok).toBe(false);
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: { unit: 3 } }] }).ok).toBe(false);
  });

  it("a createItem with a non-string name or brand refuses", () => {
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: { unit: "pc", name: 1 } }] }).ok).toBe(false);
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: { unit: "pc", brand: 1 } }] }).ok).toBe(false);
  });

  it("a createItem kind outside {GOODS, SERVICES} refuses; both kinds pass", () => {
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: { unit: "pc", kind: "PARTS" } }] }).ok).toBe(false);
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", createItem: { unit: "pc", kind: "SERVICES" } }] }).ok).toBe(true);
  });

  it("a non-boolean firm refuses", () => {
    expect(validateDecisionSet({ rows: [{ rowId: "r1", action: "apply", firm: "yes" }] }).ok).toBe(false);
    expect(decisionEntryViolation([{ rowId: "r1", action: "apply", firm: false }])).toBeNull();
  });
});

describe("readDecisionFile — §5.1 file rails", () => {
  const file = (content: string, name: string) => new File([content], name, { type: "application/json" });

  it("a missing file refuses plainly", async () => {
    expect(await readDecisionFile(null)).toEqual({ ok: false, message: "Choose a decision file first." });
    expect((await readDecisionFile("decisions.json")).ok).toBe(false);
  });

  it("an empty file refuses, naming the file", async () => {
    const out = await readDecisionFile(file("", "empty.json"));
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain("empty.json");
      expect(out.message).toContain("empty");
    }
  });

  it("a file over 1 MB refuses before any parse", async () => {
    const out = await readDecisionFile(file(" ".repeat(1024 * 1024 + 1), "big.json"));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain("larger than 1 MB");
  });

  it("a non-.json name refuses; the extension check is case-insensitive", async () => {
    const bad = await readDecisionFile(file("{}", "decisions.txt"));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toContain("Only .json files");
    const goodName = await readDecisionFile(file(JSON.stringify(good), "DECISIONS.JSON"));
    expect(goodName.ok).toBe(true);
  });

  it("unparseable JSON refuses, naming the file", async () => {
    const out = await readDecisionFile(file("{not json", "broken.json"));
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain("broken.json");
      expect(out.message).toContain("not valid JSON");
    }
  });

  it("a well-formed file returns its decisions untouched", async () => {
    const out = await readDecisionFile(file(JSON.stringify(good), "set.json"));
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.fileName).toBe("set.json");
      expect(out.decisions).toEqual(good);
    }
  });
});

describe("canonical carriage — §4.1 steps 1–2, §5.3", () => {
  it("the carriage is canonicalDecisions output, and the round trip re-derives the same digest", () => {
    const carriage = canonicalCarriage(good);
    expect(carriage).toBe(canonicalDecisions(good));
    const back = decisionsFromCanonical(carriage);
    expect(back.ok).toBe(true);
    if (back.ok) {
      // The binding is content: the rebuilt set canonicalises to the
      // identical string and digest (row order and null-spelled
      // optionals are presentation, which the canonical form erases).
      expect(canonicalCarriage(back.decisions)).toBe(carriage);
      expect(carriageDigest(back.decisions)).toBe(decisionsDigest(good));
    }
  });

  it("a tampered carriage re-derives a different digest", () => {
    const parsed = JSON.parse(canonicalCarriage(good)) as Array<Record<string, unknown>>;
    parsed[0]!.action = parsed[0]!.action === "apply" ? "skip" : "apply";
    const back = decisionsFromCanonical(JSON.stringify(parsed));
    expect(back.ok).toBe(true);
    if (back.ok) expect(carriageDigest(back.decisions)).not.toBe(decisionsDigest(good));
  });

  it("garbage carriage refuses plainly", () => {
    expect(decisionsFromCanonical("{nope").ok).toBe(false);
    expect(decisionsFromCanonical("{}").ok).toBe(false);
    expect(decisionsFromCanonical("[{\"rowId\":1}]").ok).toBe(false);
  });

  it("counts split apply from skip", () => {
    expect(countDecisions(good)).toEqual({ applyCount: 2, skipCount: 1 });
  });
});

describe("readable review segments — the page judges a segment with the guard's entry-level validation", () => {
  const segment = (decisions: unknown) => ({
    digest: "d",
    decisions,
    reviewedById: "u1",
    reviewedAt: "2027-01-05T00:00:00.000Z",
  });

  it("a well-formed segment is readable and counts exactly as before (non-apply in a valid set is skip)", () => {
    const seg = segment([
      { rowId: "r1", action: "apply" },
      { rowId: "r2", action: "skip" },
    ]);
    expect(isReadableReviewSegment(seg)).toBe(true);
    expect(reviewSegmentCounts(seg)).toEqual({ applyCount: 1, skipCount: 1 });
  });

  it("a segment with a malformed entry (numeric rowId) and a digest present is NOT readable and yields no counts", () => {
    const seg = segment([{ rowId: 42, action: "apply" }]);
    expect(isReadableReviewSegment(seg)).toBe(false);
    expect(reviewSegmentCounts(seg)).toBeNull();
  });

  it("absent or non-array decisions are NOT readable", () => {
    expect(isReadableReviewSegment(segment(undefined))).toBe(false);
    expect(isReadableReviewSegment(segment("not-an-array"))).toBe(false);
    expect(isReadableReviewSegment(undefined)).toBe(false);
    expect(isReadableReviewSegment(null)).toBe(false);
    expect(reviewSegmentCounts(segment("not-an-array"))).toBeNull();
  });

  it("a null entry in decisions does not throw and yields no counts", () => {
    const seg = segment([null, { rowId: "r1", action: "apply" }]);
    expect(() => reviewSegmentCounts(seg)).not.toThrow();
    expect(reviewSegmentCounts(seg)).toBeNull();
    expect(isReadableReviewSegment(seg)).toBe(false);
  });

  it("the Phase B recorded-review refusal message names that the recorded review is the one that will apply", () => {
    expect(PHASE_B_REVIEW_RECORDED_MESSAGE).toContain("already has a recorded Phase B review");
    expect(PHASE_B_REVIEW_RECORDED_MESSAGE).toContain("cannot be replaced");
    expect(PHASE_B_REVIEW_RECORDED_MESSAGE).toContain("will apply");
  });
});

describe("Operate link gating — plan §3.1 (source pin, the batch-list page-test pattern)", () => {
  it("the batch list renders the Operate link only behind the manage_settings check (canRunSweep)", () => {
    const page = readFileSync(
      path.resolve(__dirname, "..", "src/app/(app)/pricelist/page.tsx"),
      "utf8",
    );
    expect(page).toContain('const canRunSweep = can(user, "manage_settings")');
    // The Operate link's render condition is gated on that check.
    const operateAt = page.indexOf("/operate");
    expect(operateAt).toBeGreaterThan(-1);
    const condition = page.slice(Math.max(0, operateAt - 220), operateAt);
    expect(condition).toContain("canRunSweep &&");
  });
});

describe("readOperateJournal — the door's defensive journal read", () => {
  it("garbage reads as an empty journal", () => {
    expect(readOperateJournal(null)).toEqual({});
    expect(readOperateJournal("x")).toEqual({});
    expect(readOperateJournal({ review: { digest: 3 } })).toEqual({});
  });

  it("segments read through with their fields", () => {
    const journal = readOperateJournal({
      review: { digest: "d1", decisions: [{ rowId: "r", action: "apply" }], reviewedById: "u1", reviewedAt: "2027-01-05T00:00:00.000Z" },
      phaseB: {
        review: { digest: "d2", decisions: [], reviewedById: "u1", reviewedAt: "2027-01-05T00:00:00.000Z" },
        apply: {
          appliedById: "u1",
          appliedAt: "2027-01-06T00:00:00.000Z",
          effects: [{ type: "item-created", itemId: "i1" }],
          linksCreated: 2,
          unresolvedLinks: [{ optionItemId: "o1", unitRowId: "row-9", unitName: "Server", unitCode: "SVR-9" }],
        },
      },
    });
    expect(journal.review?.digest).toBe("d1");
    expect(journal.phaseB?.review?.digest).toBe("d2");
    expect(journal.phaseB?.apply?.linksCreated).toBe(2);
    expect(journal.phaseB?.apply?.unresolvedLinks).toEqual([
      { optionItemId: "o1", unitRowId: "row-9", unitName: "Server", unitCode: "SVR-9" },
    ]);
  });
});
