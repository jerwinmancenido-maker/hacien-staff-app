/**
 * The MoneyField's in-edit formatter (Settings PR 8, plan §5 #18 +
 * §9.5): the pure planner behind live regrouping while typing.
 *
 * The rules under test, all settled before this PR:
 * - Grouping is display-only and caret-relative: after a reformat the
 *   caret sits after the same digit it was after before it.
 * - Backspace just after a comma (or forward-delete just before one)
 *   spends the keystroke on the neighbouring digit — the comma alone
 *   is never the thing deleted.
 * - A paste/drop is never reinterpreted (null): Money.parse's
 *   grouping rule refuses a mis-grouped paste at blur/submit, and
 *   this planner must not launder it into a different number.
 * - Nor may a LATER keystroke launder it: when the text already in
 *   the field is not canonically grouped (a declined paste standing
 *   as typed), every edit declines until the user clears or corrects
 *   it — the separator-deletion branch must never spend a digit on
 *   behalf of a refused string. Only typing input types regroup;
 *   replacement text, undo/redo and composition inserts decline too.
 * - Text that is not money-shaped (letters, a sign, a second dot)
 *   declines (null) and keeps the component's PR 1 path.
 */
import { describe, expect, it } from "vitest";
import { planMoneyEdit } from "@/lib/settings/catalog/money-edit";

const type = "insertText";
const backspace = "deleteContentBackward";
const forwardDelete = "deleteContentForward";

describe("planMoneyEdit — typing regroups live", () => {
  it("grows separators as digits accumulate", () => {
    expect(planMoneyEdit("", "5", 1, type)).toEqual({ text: "5", caret: 1 });
    expect(planMoneyEdit("500", "5000", 4, type)).toEqual({ text: "5,000", caret: 5 });
    expect(planMoneyEdit("50,000", "50,0000", 7, type)).toEqual({ text: "500,000", caret: 7 });
    expect(planMoneyEdit("3,000,000", "3,000,0000", 10, type)).toEqual({
      text: "30,000,000",
      caret: 10,
    });
  });

  it("keeps the caret after the same digit on a middle insert", () => {
    // "500,000", caret after the "5"; typing "2" inserts it there —
    // the browser shows "5200,000" with the caret after the "2", and
    // the regrouped text keeps the caret after the same "2".
    expect(planMoneyEdit("500,000", "5200,000", 2, type)).toEqual({ text: "5,200,000", caret: 3 });
    // Caret mid-number: "500,000" after "50", type "9" — a seventh
    // digit joins the stream (5,090,000) and the caret stays right
    // after the typed "9".
    expect(planMoneyEdit("500,000", "5090,000", 3, type)).toEqual({ text: "5,090,000", caret: 4 });
  });

  it("handles the decimal point and fraction digits", () => {
    // (The field's standing text is the grouped "1,000" — the
    // planner formats the fourth digit in the same keystroke that
    // types it, so an ungrouped "1000" never stands as prev.)
    expect(planMoneyEdit("1,000", "1,000.", 6, type)).toEqual({ text: "1,000.", caret: 6 });
    expect(planMoneyEdit("100.", "100.5", 5, type)).toEqual({ text: "100.5", caret: 5 });
    expect(planMoneyEdit("100.5", "100.50", 6, type)).toEqual({ text: "100.50", caret: 6 });
  });

  it("treats a typed comma as a no-op (grouping is derived, not typed)", () => {
    expect(planMoneyEdit("500", "500,", 4, type)).toEqual({ text: "500", caret: 3 });
    expect(planMoneyEdit("100.5", "100.5,", 6, type)).toEqual({ text: "100.5", caret: 5 });
  });

  it("clears to empty", () => {
    expect(planMoneyEdit("500,000", "", 0, backspace)).toEqual({ text: "", caret: 0 });
  });
});

describe("planMoneyEdit — separator deletion spends the digit", () => {
  it("backspace just after a comma deletes the digit before it", () => {
    // "500,000" caret after the comma; backspace removes the comma in
    // the browser — the plan removes the last "0" of "500" instead
    // and the caret lands after "50".
    expect(planMoneyEdit("500,000", "500000", 3, backspace)).toEqual({ text: "50,000", caret: 2 });
    expect(planMoneyEdit("1,000", "1000", 1, backspace)).toEqual({ text: "000", caret: 0 });
  });

  it("forward-delete separator removal preserves the significant-digit caret (PR-H proving case)", () => {
    // "123,456,789", caret after "123" (3 significant digits); the
    // browser forward-deletes the comma and the planner spends the
    // "4". Significant-digit preservation puts the caret after 3
    // significant digits in "12,356,789" — index 4. (The old
    // text-index rule returned caret 3, after only 2 significant
    // digits.)
    expect(planMoneyEdit("123,456,789", "123456,789", 3, forwardDelete)).toEqual({
      text: "12,356,789",
      caret: 4,
    });
  });

  it("forward-delete just before a comma deletes the digit after it", () => {
    // PR-H deliberate rule reversal: the caret follows
    // SIGNIFICANT-DIGIT preservation, not its old text index — after
    // the spent digit is removed and the text regroups, the caret
    // sits after the same number of significant digits it sat after
    // before the gesture.
    // "500,000": 3 significant digits before the caret; the spent
    // digit is the first "0" after the comma, leaving "50,000",
    // where the caret after 3 significant digits is index 4
    // (was 3 under the text-index rule).
    expect(planMoneyEdit("500,000", "500000", 3, forwardDelete)).toEqual({
      text: "50,000",
      caret: 4,
    });
    // "500,000,000": 6 significant digits before the caret; the
    // spent digit leaves "50,000,000", where the caret after 6
    // significant digits is index 8 (was 7 under the text-index rule).
    expect(planMoneyEdit("500,000,000", "500,000000", 7, forwardDelete)).toEqual({
      text: "50,000,000",
      caret: 8,
    });
    // "1,000": 1 significant digit before the caret — caret 1 under
    // BOTH rules; this pin is unchanged by the reversal.
    expect(planMoneyEdit("1,000", "1000", 1, forwardDelete)).toEqual({ text: "100", caret: 1 });
  });

  it("backspacing a plain digit regroups around the caret as usual", () => {
    // "500,000", caret after the first "0" past the comma; backspace
    // removes that digit — the streams differ, so no separator rule.
    expect(planMoneyEdit("500,000", "500,00", 4, backspace)).toEqual({ text: "50,000", caret: 4 });
  });
});

describe("planMoneyEdit — declines what is not its to reformat", () => {
  it("never reinterprets a paste or drop", () => {
    expect(planMoneyEdit("500", "12,34", 5, "insertFromPaste")).toBeNull();
    expect(planMoneyEdit("", "₱ 3,000,000", 11, "insertFromPaste")).toBeNull();
    expect(planMoneyEdit("", "3000000", 7, "insertFromDrop")).toBeNull();
  });

  it("declines non-money-shaped text", () => {
    expect(planMoneyEdit("500", "500a", 4, type)).toBeNull();
    expect(planMoneyEdit("100.5", "100.5.", 6, type)).toBeNull();
    expect(planMoneyEdit("", "-500", 4, type)).toBeNull();
    expect(planMoneyEdit("500", "5 00", 4, type)).toBeNull();
  });

  it("declines every edit while a mis-grouped string stands in the field", () => {
    // The paste itself was declined; the field shows "12,34" as typed
    // and Money.parse refuses it. Typing on must not regroup it into
    // the valid "12,345" — that reading is the system's, not the
    // user's. The planner stays out; the PR 1 path owns the field.
    expect(planMoneyEdit("12,34", "12,345", 5, type)).toBeNull();
    expect(planMoneyEdit("12,34", "129,34", 3, type)).toBeNull();
    expect(planMoneyEdit("1,23,456", "1,23,4567", 8, type)).toBeNull();
    // Backspace over the declined string's comma must NOT spend the
    // neighbouring digit (which would post ₱234 for a refused text):
    // the planner declines and the user's own keystroke — removing
    // the comma, leaving "1234" — is judged by Money.parse as typed.
    expect(planMoneyEdit("12,34", "1234", 2, backspace)).toBeNull();
    expect(planMoneyEdit("12,34", "1234", 2, forwardDelete)).toBeNull();
  });

  it("declines every edit while a comma stands in the fraction", () => {
    // "100.5,5" is a refused string too (Money.parse rejects a comma
    // in the fraction). Stripping that comma would read it as
    // ₱100.55 — the same laundering through the fraction. The
    // integer part being well-grouped does not rescue it: the guard
    // compares the WHOLE text against its canonical formatting.
    expect(planMoneyEdit("100.5,5", "100.5,55", 7, type)).toBeNull();
    expect(planMoneyEdit("100.5,5", "1000.5,5", 4, type)).toBeNull();
    expect(planMoneyEdit("100.5,5", "100.55", 5, backspace)).toBeNull();
    // (A comma JUST TYPED into the fraction of a canonical value is
    // the one exception: its digit stream is unchanged, so it stays
    // the no-op pinned by "treats a typed comma as a no-op" above.)
  });

  it("declines stray comma placements in the standing text", () => {
    expect(planMoneyEdit(",500", ",5005", 5, type)).toBeNull();
    expect(planMoneyEdit("500,", "500,5", 5, type)).toBeNull();
    expect(planMoneyEdit("1,234.5", "1,234.55", 8, type)).toEqual({ text: "1,234.55", caret: 8 });
    expect(planMoneyEdit("500.", "500.5", 5, type)).toEqual({ text: "500.5", caret: 5 });
  });

  it("declines non-typing input types even between well-formed texts", () => {
    expect(planMoneyEdit("500,000", "500,000", 7, "historyUndo")).toBeNull();
    expect(planMoneyEdit("500,000", "500,000", 7, "historyRedo")).toBeNull();
    expect(planMoneyEdit("500,000", "500,000", 7, "insertReplacementText")).toBeNull();
    expect(planMoneyEdit("500,000", "500,000", 7, "insertCompositionText")).toBeNull();
    expect(planMoneyEdit("500,000", "500,000", 7, "")).toBeNull();
  });

  it("still plans from a canonically grouped previous text", () => {
    expect(planMoneyEdit("1,234", "1,2345", 6, type)).toEqual({ text: "12,345", caret: 6 });
    expect(planMoneyEdit("12,345", "12,345", 6, type)).toEqual({ text: "12,345", caret: 6 });
  });
});
