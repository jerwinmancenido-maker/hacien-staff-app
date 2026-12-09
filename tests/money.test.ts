/**
 * Money value object (Settings plan §4) — edge-case unit tests.
 *
 * The cases are the plan §8 PR 1 row's named set (zero, centavos
 * decimals, hand-typed separators, leading zeros, max approval-limit
 * magnitudes, a pasted "₱ 3,000,000") plus the refusal family: a value
 * that cannot be represented exactly in centavos never exists — it is
 * refused at birth, never rounded (money_and_concurrency_patterns).
 */
import { describe, expect, it } from "vitest";
import { Money, MoneyError } from "@/lib/money";

describe("Money.parse — the accepted shapes", () => {
  it("zero, in every typed form", () => {
    expect(Money.parse("0").centavos).toBe(0);
    expect(Money.parse("0.00").centavos).toBe(0);
    expect(Money.parse("₱0").centavos).toBe(0);
    expect(Money.zero().isZero).toBe(true);
  });

  it("centavos decimals land exactly", () => {
    expect(Money.parse("100.50").centavos).toBe(10050);
    expect(Money.parse("0.01").centavos).toBe(1);
    expect(Money.parse("25,500.75").centavos).toBe(2550075);
    expect(Money.parse(".5").centavos).toBe(50);
  });

  it("hand-typed thousands separators are stripped", () => {
    expect(Money.parse("1,234,567.89").centavos).toBe(123456789);
    expect(Money.parse("100,000").centavos).toBe(10000000);
  });

  it("leading zeros are accepted and mean nothing", () => {
    expect(Money.parse("007").centavos).toBe(700);
    expect(Money.parse("000.50").centavos).toBe(50);
  });

  it("a pasted ₱ amount with a space parses", () => {
    const m = Money.parse("₱ 3,000,000");
    expect(m.centavos).toBe(300_000_000);
    expect(m.toPesos()).toBe(3_000_000);
  });

  it("max approval-limit magnitudes stay exact", () => {
    // The approval card's limits are whole millions; the object must
    // hold them (and well beyond) without float drift.
    expect(Money.parse("999,999,999.99").centavos).toBe(99_999_999_999);
    expect(Money.fromPesos(1_000_000_000).centavos).toBe(100_000_000_000);
  });
});

describe("Money.parse — refusals (never a silent round)", () => {
  it.each([
    ["", "empty"],
    ["   ", "blank"],
    ["₱", "a bare peso sign"],
    [".", "a bare decimal point"],
    ["abc", "letters"],
    ["1.2.3", "two decimal points"],
    ["-100", "a negative"],
    ["+100", "an explicit sign"],
    ["10.005", "three decimal places"],
    ["1,00.999", "three decimal places behind separators"],
    ["₱₱100", "a doubled peso sign"],
  ])("refuses %s (%s)", (raw) => {
    expect(() => Money.parse(raw)).toThrow(MoneyError);
    expect(Money.tryParse(raw)).toBeNull();
  });

  it.each([
    ["1,2,3", "separators that group nothing"],
    ["12,34", "a mis-grouped paste"],
    ["1,00,000", "two-digit groups"],
    ["1,2345", "a four-digit last group"],
    ["1,5", "a decimal comma (European format) — never ×10"],
    [",5", "a leading decimal comma"],
    ["5,", "a trailing comma"],
    ["1,,000", "a doubled comma"],
    ["1,50", "a decimal comma with centavos"],
    ["100.5,5", "a comma in the decimal part — never ₱100.55"],
    ["1,234.5,5", "a comma in the decimal part behind separators"],
    ["100.55,", "a trailing comma behind the decimal part"],
  ])("refuses misplaced separators: %s (%s)", (raw) => {
    expect(() => Money.parse(raw)).toThrow(MoneyError);
    expect(Money.tryParse(raw)).toBeNull();
  });

  it("accepts correctly space-grouped pastes, refuses sloppy ones", () => {
    expect(Money.parse("1 000 000").centavos).toBe(100_000_000);
    expect(Money.parse("₱ 1 234 567.89").centavos).toBe(123_456_789);
    for (const bad of ["1 00 000", "12 34", "1 000,000", "1 0"]) {
      expect(() => Money.parse(bad), bad).toThrow(MoneyError);
    }
  });
});

describe("Money.fromPesos / fromCentavos — birth rules", () => {
  it("fromPesos accepts exact-centavo numbers, incl. float artefacts", () => {
    expect(Money.fromPesos(100.5).centavos).toBe(10050);
    expect(Money.fromPesos(0.1 + 0.2).centavos).toBe(30);
    expect(Money.fromPesos(3_000_000).centavos).toBe(300_000_000);
  });

  it("fromPesos refuses sub-centavo, negative and non-finite values", () => {
    expect(() => Money.fromPesos(10.005)).toThrow(MoneyError);
    expect(() => Money.fromPesos(-1)).toThrow(MoneyError);
    expect(() => Money.fromPesos(Number.NaN)).toThrow(MoneyError);
    expect(() => Money.fromPesos(Number.POSITIVE_INFINITY)).toThrow(MoneyError);
  });

  it("fromCentavos refuses fractions, negatives and unsafe magnitudes", () => {
    expect(() => Money.fromCentavos(100.5)).toThrow(MoneyError);
    expect(() => Money.fromCentavos(-100)).toThrow(MoneyError);
    expect(() => Money.fromCentavos(Number.MAX_SAFE_INTEGER + 1)).toThrow(MoneyError);
  });
});

describe("Money display + payload forms", () => {
  it("format groups thousands and follows the peso decimal rule", () => {
    expect(Money.fromCentavos(300_000_000).format()).toBe("3,000,000");
    expect(Money.fromCentavos(10050).format()).toBe("100.50");
    expect(Money.fromCentavos(5).format()).toBe("0.05");
    expect(Money.zero().format()).toBe("0");
    expect(Money.fromCentavos(123456789).format()).toBe("1,234,567.89");
  });

  it("toPesosString is the plain payload form (no separators, no sign)", () => {
    expect(Money.fromCentavos(300_000_000).toPesosString()).toBe("3000000");
    expect(Money.fromCentavos(10050).toPesosString()).toBe("100.50");
    expect(Money.zero().toPesosString()).toBe("0");
  });

  it("round-trips: parse(format(x)) === x and parse(toPesosString(x)) === x", () => {
    for (const centavos of [0, 1, 50, 10050, 300_000_000, 99_999_999_999]) {
      const m = Money.fromCentavos(centavos);
      expect(Money.parse(m.format()).equals(m)).toBe(true);
      expect(Money.parse(m.toPesosString()).equals(m)).toBe(true);
    }
  });

  it("compares by centavos", () => {
    expect(Money.parse("100").compare(Money.parse("99.99"))).toBeGreaterThan(0);
    expect(Money.parse("100").equals(Money.fromPesos(100))).toBe(true);
  });
});
