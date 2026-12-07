// SellingPrice value object (catalogue plan §3.2): the store selling price,
// parsed exactly through the quote calc helpers — no floats, no new money
// math. Rejects negatives and more than 2 decimal places; a value above
// ₱1,000,000.00 is an outlier and is refused unless the write carries an
// explicit price-confirmed flag.

import { fromScaled, toScaled } from "../quotes/calc";
import { CatalogueRuleError } from "./errors";

const CENTS = 2;
/** ₱1,000,000.00 in centavos. */
export const OUTLIER_LIMIT_SCALED = 100_000_000n;
/** The sellingPrice column is Decimal(15,2): ₱9,999,999,999,999.99 in
 * centavos is the largest value it can hold. Anything beyond that is
 * refused here in plain words instead of dying on the column with a raw
 * database error (review round 1, minor 9a). */
export const COLUMN_MAX_SCALED = 999_999_999_999_999n;

export class SellingPrice {
  private constructor(readonly scaled: bigint) {}

  /** Canonical peso string with exactly 2 decimals, e.g. "1234.50". */
  get pesos(): string {
    return fromScaled(this.scaled, CENTS);
  }

  static parse(raw: string | number, opts?: { priceConfirmed?: boolean }): SellingPrice {
    const text = String(raw).trim().replace(/,/g, "");
    if (text === "") throw new CatalogueRuleError("Enter a selling price, or set the price state to On quotation.", "sellingPrice");
    if (text.startsWith("-")) throw new CatalogueRuleError("A selling price can't be negative.", "sellingPrice");
    if (!/^\d+(\.\d+)?$/.test(text)) throw new CatalogueRuleError("Enter the selling price as a peso amount, e.g. 12,500.00.", "sellingPrice");
    const frac = text.split(".")[1] ?? "";
    if (frac.length > 2) throw new CatalogueRuleError("A selling price can have at most 2 decimal places.", "sellingPrice");
    const scaled = toScaled(text, CENTS);
    if (scaled > COLUMN_MAX_SCALED) {
      throw new CatalogueRuleError(
        "That price is too large to record — the most the store can hold is ₱9,999,999,999,999.99. Check the amount and try again.",
        "sellingPrice",
      );
    }
    if (scaled > OUTLIER_LIMIT_SCALED && !opts?.priceConfirmed) {
      throw new CatalogueRuleError(
        "That price is over ₱1,000,000.00. If it is right, tick the price-confirmed box and save again — an extra zero is easy to type by mistake.",
        "sellingPrice",
      );
    }
    return new SellingPrice(scaled);
  }

  /** Parse a stored Decimal string (already validated when written). */
  static fromStored(value: string): SellingPrice {
    return new SellingPrice(toScaled(value, CENTS));
  }
}
