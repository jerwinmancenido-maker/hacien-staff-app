/** A pricelist rule refused a write. The message is plain words for staff. */
export class PricelistRuleError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
    this.name = "PricelistRuleError";
  }
}
