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
