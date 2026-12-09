/**
 * Money — the peso value object (Settings plan §4; OOP rule 5).
 *
 * Money travels as integer centavos end to end (money_and_concurrency_
 * patterns: no float ever carries a money value). A `Money` is born only
 * from an exact centavo count or from a parsed string that lands on an
 * exact centavo — floats, negatives and silent rounding are refused at
 * birth, so every value that exists is safe to compare, store and post.
 * Conversion happens at the edges only: `format()` for display (the
 * app's formatPesoLimit decimal rule — whole pesos drop the decimals,
 * fractional amounts keep two) and `toPesosString()` for form payloads
 * and model values.
 */

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

const groupFormatter = new Intl.NumberFormat("en-PH", {
  maximumFractionDigits: 0,
});

function assertCentavos(centavos: number, what: string): void {
  if (!Number.isFinite(centavos) || !Number.isInteger(centavos)) {
    throw new MoneyError(`${what} must be an exact centavo count, got ${centavos}.`);
  }
  if (centavos < 0) {
    throw new MoneyError(`${what} must not be negative, got ${centavos}.`);
  }
  if (!Number.isSafeInteger(centavos)) {
    throw new MoneyError(`${what} is larger than the largest exact money value.`);
  }
}

export class Money {
  /** The value, in integer centavos. Never a float, never negative. */
  readonly centavos: number;

  private constructor(centavos: number) {
    this.centavos = centavos;
  }

  static fromCentavos(centavos: number): Money {
    assertCentavos(centavos, "Centavos");
    return new Money(centavos);
  }

  /**
   * From a peso amount carried as a number (a settings value, a model
   * value). The number must land on an exact centavo: 100.5 is fine
   * (₱100.50); 10.005 is refused — it is not a money value, and rounding
   * it silently is how money bugs ship.
   */
  static fromPesos(pesos: number): Money {
    if (!Number.isFinite(pesos)) {
      throw new MoneyError(`A peso amount must be a finite number, got ${pesos}.`);
    }
    if (pesos < 0) {
      throw new MoneyError(`A peso amount must not be negative, got ${pesos}.`);
    }
    const centavos = pesos * 100;
    const rounded = Math.round(centavos);
    if (Math.abs(centavos - rounded) > 1e-6) {
      throw new MoneyError(`₱${pesos} does not land on an exact centavo.`);
    }
    return Money.fromCentavos(rounded);
  }

  /**
   * Parse what a person types or pastes into a money input: an optional
   * leading ₱, spaces, hand-typed thousands separators and leading zeros
   * are accepted ("₱ 3,000,000", "007", "25,500.50"); an empty string, a
   * negative, letters, a second decimal point, or more than two decimal
   * places are refused — never rounded. Separators must GROUP correctly
   * when present ("1,234,567" parses; "12,34" and "1,2,3" are refused,
   * not reinterpreted — a mis-grouped paste is a typo, not a number).
   * A separator in the decimal part is refused on the same rule
   * ("100.5,5" is not ₱100.55). The same grouping rule applies to
   * space separators ("1 000 000").
   */
  static parse(raw: string): Money {
    if (typeof raw !== "string") {
      throw new MoneyError(`Money input must be text, got ${typeof raw}.`);
    }
    let s = raw.trim();
    if (s.startsWith("₱")) s = s.slice(1).trim();
    // Space-grouped pastes ("1 000 000", a common spreadsheet/PDF
    // format) are accepted under the same strict grouping rule; any
    // other internal spacing is refused rather than guessed at.
    if (s.includes(" ")) {
      if (!/^\d{1,3}( \d{3})*(\.\d{1,2})?$/.test(s)) {
        throw new MoneyError(`Money input has misplaced thousands separators: "${raw}".`);
      }
      s = s.replace(/ /g, "");
    }
    if (s.includes(",")) {
      // The grouping rule covers the WHOLE string: separators group
      // the integer part in threes, and the decimal part (when a point
      // is present) carries digits only. Testing the integer part
      // alone would let "100.5,5" through and the comma strip below
      // would silently read it as ₱100.55.
      if (!/^\d{1,3}(,\d{3})*(\.\d*)?$/.test(s)) {
        throw new MoneyError(`Money input has misplaced thousands separators: "${raw}".`);
      }
    }
    s = s.replace(/,/g, "");
    if (s === "") {
      throw new MoneyError("Money input is empty.");
    }
    if (s.startsWith("-") || s.startsWith("+")) {
      throw new MoneyError(`Money input must not carry a sign: "${raw}".`);
    }
    const match = /^(\d*)(?:\.(\d*))?$/.exec(s);
    if (!match || (match[1] === "" && !match[2])) {
      throw new MoneyError(`Money input is not a peso amount: "${raw}".`);
    }
    const frac = match[2] ?? "";
    if (frac.length > 2) {
      throw new MoneyError(`Money input has more than two decimal places: "${raw}".`);
    }
    const pesos = Number(match[1] === "" ? "0" : match[1]);
    const cents = Number((frac + "00").slice(0, 2));
    return Money.fromCentavos(pesos * 100 + cents);
  }

  /** Parse, or null when the text is not a money value. */
  static tryParse(raw: string): Money | null {
    try {
      return Money.parse(raw);
    } catch {
      return null;
    }
  }

  static zero(): Money {
    return new Money(0);
  }

  get isZero(): boolean {
    return this.centavos === 0;
  }

  /** The peso amount as a number — an edge conversion, for model values. */
  toPesos(): number {
    return this.centavos / 100;
  }

  /** The peso amount as a plain string ("3000000", "1234.56") — for form payloads. */
  toPesosString(): string {
    const pesos = Math.floor(this.centavos / 100);
    const cents = this.centavos % 100;
    return cents === 0 ? String(pesos) : `${pesos}.${String(cents).padStart(2, "0")}`;
  }

  /**
   * Display form: thousands separators, whole pesos without decimals,
   * fractional amounts with exactly two (formatPesoLimit's rule). No ₱
   * sign — the sign is the caller's adornment (an input prefix, a print
   * label); the value object owns the digits.
   */
  format(): string {
    const pesos = Math.floor(this.centavos / 100);
    const cents = this.centavos % 100;
    const grouped = groupFormatter.format(pesos);
    return cents === 0 ? grouped : `${grouped}.${String(cents).padStart(2, "0")}`;
  }

  equals(other: Money): boolean {
    return this.centavos === other.centavos;
  }

  compare(other: Money): number {
    return this.centavos - other.centavos;
  }
}
