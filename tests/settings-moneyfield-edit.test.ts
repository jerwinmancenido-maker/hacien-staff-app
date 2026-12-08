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
    expect(planMoneyEdit("1000", "1000.", 5, type)).toEqual({ text: "1,000.", caret: 6 });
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

  it("forward-delete just before a comma deletes the digit after it", () => {
    expect(planMoneyEdit("500,000", "500000", 3, forwardDelete)).toEqual({
      text: "50,000",
      caret: 4,
    });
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
});
