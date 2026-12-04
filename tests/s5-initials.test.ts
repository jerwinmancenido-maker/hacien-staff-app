import { describe, expect, it } from "vitest";
import { initials } from "@/lib/format";

/**
 * Step 5 task 7.11 (findings 65, 106): initials() must derive from LETTERS ONLY.
 *
 * Rule pinned here:
 * - Split the name into whitespace-separated words.
 * - A word is "letter-bearing" if it contains at least one Unicode letter;
 *   its initial is its FIRST letter (non-letter characters such as "(",
 *   ")", "-", "'", digits and punctuation are skipped, never emitted).
 * - The result is the initial of the first letter-bearing word plus, when
 *   there are two or more letter-bearing words, the initial of the last
 *   letter-bearing word. A word in parentheses still counts (its letters
 *   are letters); a word with no letter is skipped and the search moves
 *   inward to the next word that has one.
 * - One letter-bearing word yields one initial; none yields "?".
 */
describe("initials: letters only (7.11)", () => {
  it("normal multi-word name", () => {
    expect(initials("Juan Dela Cruz")).toBe("JC");
    expect(initials("Ana Santos")).toBe("AS");
  });

  it("parenthesised final word does not emit '('", () => {
    expect(initials("Ana (Admin)")).toBe("AA");
    expect(initials("Juan Dela Cruz (JD)")).toBe("JJ");
  });

  it("parenthesised first word", () => {
    expect(initials("(Admin) Ana Santos")).toBe("AS");
    expect(initials("(JD) Juan Cruz")).toBe("JC");
  });

  it("single name", () => {
    expect(initials("Ana")).toBe("A");
  });

  it("single name in parentheses only", () => {
    expect(initials("(Admin)")).toBe("A");
  });

  it("punctuation and hyphens are skipped, letters used", () => {
    expect(initials("Mary-Jane Watson")).toBe("MW");
    expect(initials("Jean-Luc Picard")).toBe("JP");
    expect(initials("O'Brien Smith")).toBe("OS");
  });

  it("empty and whitespace yield '?'", () => {
    expect(initials("")).toBe("?");
    expect(initials("   ")).toBe("?");
  });

  it("digits-only words are skipped / yield '?'", () => {
    expect(initials("123 456")).toBe("?");
    expect(initials("123 Ana Santos")).toBe("AS");
    expect(initials("Ana 123")).toBe("A");
    expect(initials("Ana (123)")).toBe("A");
  });

  it("never contains a non-letter", () => {
    for (const n of ["Ana (Admin)", "(JD) Cruz", "A (", "(( Ana", "123 (x)"]) {
      expect(initials(n)).toMatch(/^[A-Z?]+$/);
    }
  });
});
