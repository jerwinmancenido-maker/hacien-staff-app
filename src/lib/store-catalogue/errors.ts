/** A catalogue rule refused a write. The message is plain words for staff. */
export class CatalogueRuleError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
    this.name = "CatalogueRuleError";
  }
}

/** Internal: a publish refusal inside the publish transaction. Caught by
 * the publish entry points and returned as a result, never thrown to callers. */
export class PublishRefusal extends Error {
  constructor(
    message: string,
    public issues?: readonly string[],
  ) {
    super(message);
    this.name = "PublishRefusal";
  }
}
