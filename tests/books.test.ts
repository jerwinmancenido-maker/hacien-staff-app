import { describe, expect, it } from "vitest";
import { dealsNavHrefs } from "@/components/Sidebar";
import { BOOKS_FORBIDDEN_VAT_KEYS, REGISTER_CONFIGS, REGISTER_KEYS } from "@/lib/books/config";
import {
  buildRegister,
  CASH_COLLECTED_TOTAL_LABEL,
  csvCell,
  INVOICED_TOTAL_LABEL,
  registerHasVatColumn,
  registerToCsv,
  sumMoney,
} from "@/lib/books/registers";
import { booksEnabledFromEnv } from "@/lib/books/features";
import {
  currentMonthPeriod,
  instantInPeriod,
  manilaYmdFromInstant,
  parseBooksPeriod,
  ymdInPeriod,
} from "@/lib/books/period";
import { can, roleFlags, type PermissionUser, type Role } from "@/lib/permissions";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import type { BookSourceRow } from "@/lib/books/registers";

function user(roles: Role[]): PermissionUser {
  return { ...roleFlags(roles), active: true, canSeeCosts: false };
}

describe("view_books permission", () => {
  it("Admin and Approver only", () => {
    expect(can(user(["ADMIN"]), "view_books")).toBe(true);
    expect(can(user(["APPROVER"]), "view_books")).toBe(true);
    expect(can(user(["STAFF"]), "view_books")).toBe(false);
    expect(can(user(["VIEWER"]), "view_books")).toBe(false);
  });
});

describe("books feature flag", () => {
  it("defaults off; env overrides", () => {
    expect(booksEnabledFromEnv({})).toBe(null);
    expect(booksEnabledFromEnv({ BOOKS_ENABLED: "true" })).toBe(true);
    expect(booksEnabledFromEnv({ BOOKS_ENABLED: "0" })).toBe(false);
    expect(DEFAULT_SETTINGS.features.booksEnabled).toBe(false);
  });

  it("sidebar Books item needs BOOKS_ENABLED and view_books; Cash/Payables stay independently gated", () => {
    const base = { canSeeCosts: true, canEdit: true, cashEnabled: true, payablesEnabled: true };
    expect(dealsNavHrefs({ ...base, booksEnabled: false, canViewBooks: true })).not.toContain("/books");
    expect(dealsNavHrefs({ ...base, booksEnabled: true, canViewBooks: false })).not.toContain("/books");
    expect(dealsNavHrefs({ ...base, booksEnabled: true, canViewBooks: true })).toContain("/books");
    expect(dealsNavHrefs({ ...base, booksEnabled: true, canViewBooks: true, cashEnabled: false })).not.toContain("/cash");
    expect(dealsNavHrefs({ ...base, booksEnabled: true, canViewBooks: true, payablesEnabled: false })).not.toContain("/payables");
    // Tax worksheets live under Books (/books/tax) — no separate Deals nav item;
    // gating is booksOnly via filterDealsNavItems (same path as Cash/Payables flags).
    const hrefs = dealsNavHrefs({ ...base, booksEnabled: true, canViewBooks: true });
    expect(hrefs).not.toContain("/books/tax");
    expect(hrefs.filter((h) => h.startsWith("/books")).length).toBe(1);
  });
});

describe("cash gating inside books rows", () => {
  it("allows expense rows with null href when Cash is off (no /cash bypass)", () => {
    const sources: BookSourceRow[] = [
      row({ id: "e1", kind: "EXPENSE", date: "2026-06-05", amount: "50.00", ewt: "0.00", href: null }),
      row({ id: "p1", kind: "SUPPLIER_PAYMENT", date: "2026-06-04", amount: "40.00", ewt: "4.00", href: "/payables/payments/p1" }),
    ];
    const reg = buildRegister(REGISTER_CONFIGS.disbursements, sources, "2026-06-01", "2026-06-30");
    expect(reg.rowCount).toBe(2);
    expect(reg.rows.find((r) => r.kind === "EXPENSE")?.href).toBeNull();
    expect(reg.rows.find((r) => r.kind === "SUPPLIER_PAYMENT")?.href).toMatch(/^\/payables\//);
  });
});

describe("CSV formula injection (csvCell)", () => {
  it("leaves plain numeric negatives unescaped", () => {
    expect(csvCell("-500.00")).toBe("-500.00");
    // Plain positives / zero decimals stay unescaped (not formula-prefixed)
    expect(csvCell("500")).toBe("500");
    expect(csvCell("0.00")).toBe("0.00");
  });

  it("prefixes formula-risky cells with a leading apostrophe", () => {
    expect(csvCell("-1+1")).toBe("'-1+1");
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell("-cmd")).toBe("'-cmd");
    // Still cover + and CR (existing formula-risk prefixes)
    expect(csvCell("+cmd")).toBe("'+cmd");
    expect(csvCell("\rCR")).toBe("'\rCR");
    // Leading + with digits, and scientific-ish minus (not plain decimal) → escaped
    expect(csvCell("+1+1")).toBe("'+1+1");
    expect(csvCell("-5e3")).toBe("'-5e3");
  });

  it("leaves normal text alone; still quotes commas and embedded quotes", () => {
    expect(csvCell("Sample Corp")).toBe("Sample Corp");
    expect(csvCell("100.00")).toBe("100.00");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    // Formula risk + comma → apostrophe first, then quote the whole cell
    expect(csvCell("=1,2")).toBe('"\'=1,2"');
    // Comma in an otherwise numeric-looking value → quoted
    expect(csvCell("1,000")).toBe('"1,000"');
  });
});

describe("no VAT fields on Books registers", () => {
  it("column configs never include VAT / input tax", () => {
    for (const key of REGISTER_KEYS) {
      const cfg = REGISTER_CONFIGS[key];
      expect(registerHasVatColumn(cfg)).toBe(false);
      for (const col of cfg.columns) {
        for (const bad of BOOKS_FORBIDDEN_VAT_KEYS) {
          expect(col.key.toLowerCase()).not.toContain(bad.toLowerCase().replace(/_/g, ""));
          expect(col.label.toLowerCase()).not.toMatch(/vat|input tax|output tax/);
        }
      }
    }
  });
});

describe("PHT period boundaries (including UTC-stored timestamps)", () => {
  it("maps Manila calendar days from UTC instants", () => {
    // 23:59 PHT on 2026-03-31 = 15:59 UTC → still March 31
    expect(manilaYmdFromInstant(new Date("2026-03-31T15:59:00.000Z"))).toBe("2026-03-31");
    // 00:00 PHT on 2026-04-01 = 16:00 UTC March 31 → April 1
    expect(manilaYmdFromInstant(new Date("2026-03-31T16:00:00.000Z"))).toBe("2026-04-01");
  });

  it("includes 23:59 PHT last day; excludes 00:00 PHT next day", () => {
    const from = "2026-03-01";
    const to = "2026-03-31";
    expect(instantInPeriod(new Date("2026-03-31T15:59:59.000Z"), from, to)).toBe(true);
    expect(instantInPeriod(new Date("2026-03-31T16:00:00.000Z"), from, to)).toBe(false);
    // DATE-column style (UTC midnight of Manila day)
    expect(instantInPeriod(new Date("2026-03-31T00:00:00.000Z"), from, to)).toBe(true);
    expect(instantInPeriod(new Date("2026-04-01T00:00:00.000Z"), from, to)).toBe(false);
  });

  it("defaults to current Manila month", () => {
    const fixed = new Date("2026-10-15T08:00:00.000Z"); // still Oct 15 PHT
    const p = currentMonthPeriod(fixed);
    expect(p.fromYmd).toBe("2026-10-01");
    expect(p.toYmd).toBe("2026-10-31");
    expect(p.isDefaultMonth).toBe(true);
    const custom = parseBooksPeriod("2026-02-01", "2026-02-28", fixed);
    expect(custom.isDefaultMonth).toBe(false);
    expect(ymdInPeriod("2026-02-15", custom.fromYmd, custom.toYmd)).toBe(true);
  });
});

function row(partial: Partial<BookSourceRow> & Pick<BookSourceRow, "id" | "kind" | "date" | "amount">): BookSourceRow {
  return {
    documentNumber: partial.documentNumber ?? `DOC-${partial.id}`,
    party: partial.party ?? "Party",
    particulars: partial.particulars ?? "Particulars",
    ewt: partial.ewt ?? null,
    href: partial.href ?? `/x/${partial.id}`,
    voided: partial.voided,
    ...partial,
  };
}

describe("sales register — separate Invoiced / Collected totals (no combined)", () => {
  const sales = REGISTER_CONFIGS.sales;

  it("seed case: Invoiced 15000 and Collected 5000; never a 20000 combined total", () => {
    const sources: BookSourceRow[] = [
      row({ id: "inv", kind: "BILLING", date: "2026-03-10", amount: "15000.00", ewt: "150.00" }),
      row({ id: "col", kind: "COLLECTION", date: "2026-03-15", amount: "5000.00", ewt: "0.00" }),
    ];
    const reg = buildRegister(sales, sources, "2026-03-01", "2026-03-31");
    expect(reg.periodAmountTotal).toBeNull();
    expect(reg.salesPeriodTotals).toEqual({
      invoicedAmount: "15000.00",
      invoicedEwt: "150.00",
      collectedAmount: "5000.00",
      collectedEwt: "0.00",
    });
    const csv = registerToCsv(sales, reg);
    expect(csv).toContain(INVOICED_TOTAL_LABEL);
    expect(csv).toContain(CASH_COLLECTED_TOTAL_LABEL);
    expect(csv).toContain("15000.00");
    expect(csv).toContain("5000.00");
    expect(csv).not.toContain("20000");
    expect(csv).not.toContain("20,000");
    expect(csv).not.toContain("Period total");
  });

  it("voids show at 0.00 and drop out of the matching total only", () => {
    const sources: BookSourceRow[] = [
      row({ id: "1", kind: "BILLING", date: "2026-03-10", amount: "1000.10", ewt: "10.01" }),
      row({ id: "2", kind: "COLLECTION", date: "2026-03-15", amount: "250.25", ewt: "0.00" }),
      row({ id: "3", kind: "BILLING", date: "2026-03-20", amount: "999.99", ewt: "5.00", voided: true }),
      row({ id: "4", kind: "SUPPLIER_BILL", date: "2026-03-12", amount: "500.00" }),
      row({ id: "5", kind: "COLLECTION", date: "2026-04-01", amount: "50.00", ewt: "1.00" }),
    ];
    const reg = buildRegister(sales, sources, "2026-03-01", "2026-03-31");
    expect(reg.rowCount).toBe(3);
    expect(reg.salesPeriodTotals!.invoicedAmount).toBe("1000.10");
    expect(reg.salesPeriodTotals!.invoicedEwt).toBe("10.01");
    expect(reg.salesPeriodTotals!.collectedAmount).toBe("250.25");
    expect(reg.periodAmountTotal).toBeNull();
    // The void billing is a row at 0.00 (amount and EWT), and the running
    // page total does not move across it.
    const voidRow = reg.rows.find((r) => r.id === "3")!;
    expect(voidRow.amount).toBe("0.00");
    expect(voidRow.ewt).toBe("0.00");
    expect(voidRow.pageAmountTotal).toBe("1250.35");
  });

  it("page totals still accumulate row amounts on the page; CSV has no combined period line", () => {
    const cfg = { ...REGISTER_CONFIGS.sales, rowsPerPage: 2 };
    const sources = [
      row({ id: "1", kind: "BILLING", date: "2026-05-01", amount: "100.00", ewt: "1.00" }),
      row({ id: "2", kind: "BILLING", date: "2026-05-02", amount: "200.00", ewt: "2.00" }),
      row({ id: "3", kind: "COLLECTION", date: "2026-05-03", amount: "50.00", ewt: "0.50" }),
    ];
    const reg = buildRegister(cfg, sources, "2026-05-01", "2026-05-31");
    expect(reg.pageTotals).toHaveLength(2);
    expect(reg.pageTotals[0]!.amountTotal).toBe("300.00");
    expect(reg.pageTotals[1]!.amountTotal).toBe("50.00");
    expect(reg.salesPeriodTotals!.invoicedAmount).toBe("300.00");
    expect(reg.salesPeriodTotals!.collectedAmount).toBe("50.00");
    const csv = registerToCsv(cfg, reg);
    expect(csv).toContain(INVOICED_TOTAL_LABEL);
    expect(csv).toContain(CASH_COLLECTED_TOTAL_LABEL);
    expect(csv).not.toContain("Period total");
    expect(csv.toLowerCase()).not.toMatch(/\bvat\b/);
  });
});

describe("F15 — returns are negative lines in the registers", () => {
  it("a customer return nets against the Invoiced total, never Collected", () => {
    const sources: BookSourceRow[] = [
      row({ id: "inv", kind: "BILLING", date: "2026-03-10", amount: "15000.00", ewt: "150.00" }),
      row({ id: "col", kind: "COLLECTION", date: "2026-03-15", amount: "5000.00", ewt: "0.00" }),
      row({ id: "ret", kind: "CUSTOMER_RETURN", date: "2026-03-20", amount: "-3000.00" }),
    ];
    const reg = buildRegister(REGISTER_CONFIGS.sales, sources, "2026-03-01", "2026-03-31");
    expect(reg.rowCount).toBe(3);
    expect(reg.salesPeriodTotals!.invoicedAmount).toBe("12000.00");
    expect(reg.salesPeriodTotals!.collectedAmount).toBe("5000.00");
    const csv = registerToCsv(REGISTER_CONFIGS.sales, reg);
    expect(csv).toContain("-3000.00");
    expect(csv).toContain("12000.00");
  });

  it("a voided customer return shows at 0.00 like a voided billing", () => {
    const sources: BookSourceRow[] = [
      row({ id: "inv", kind: "BILLING", date: "2026-03-10", amount: "15000.00" }),
      row({ id: "ret", kind: "CUSTOMER_RETURN", date: "2026-03-20", amount: "-3000.00", voided: true }),
    ];
    const reg = buildRegister(REGISTER_CONFIGS.sales, sources, "2026-03-01", "2026-03-31");
    expect(reg.rowCount).toBe(2);
    expect(reg.salesPeriodTotals!.invoicedAmount).toBe("15000.00");
    const voidRow = reg.rows.find((r) => r.id === "ret")!;
    expect(voidRow.amount).toBe("0.00");
  });

  it("a supplier return nets the purchases period total; journal carries both return kinds", () => {
    const sources: BookSourceRow[] = [
      row({ id: "sb", kind: "SUPPLIER_BILL", date: "2026-06-03", amount: "8000.00" }),
      row({ id: "sr", kind: "SUPPLIER_RETURN", date: "2026-06-10", amount: "-2000.00" }),
      row({ id: "cr", kind: "CUSTOMER_RETURN", date: "2026-06-11", amount: "-500.00" }),
    ];
    expect(buildRegister(REGISTER_CONFIGS.purchases, sources, "2026-06-01", "2026-06-30").periodAmountTotal).toBe("6000.00");
    const journal = buildRegister(REGISTER_CONFIGS.journal, sources, "2026-06-01", "2026-06-30");
    expect(journal.rowCount).toBe(3);
    expect(journal.periodAmountTotal).toBe("5500.00");
    // Returns never leak into registers that do not list them as sources.
    expect(buildRegister(REGISTER_CONFIGS.disbursements, sources, "2026-06-01", "2026-06-30").rowCount).toBe(0);
  });
});

describe("finding 1357 — voided rows show at 0.00 in every register", () => {
  const sources: BookSourceRow[] = [
    row({ id: "sb", kind: "SUPPLIER_BILL", date: "2026-06-03", amount: "8000.00" }),
    row({ id: "sbv", kind: "SUPPLIER_BILL", date: "2026-06-04", amount: "500.00", voided: true }),
    row({ id: "pay", kind: "SUPPLIER_PAYMENT", date: "2026-06-05", amount: "1000.00", ewt: "10.00" }),
    row({ id: "payv", kind: "SUPPLIER_PAYMENT", date: "2026-06-06", amount: "700.00", ewt: "7.00", voided: true }),
    row({ id: "expv", kind: "EXPENSE", date: "2026-06-07", amount: "300.00", ewt: "3.00", voided: true }),
  ];

  it("purchases: the void supplier bill is a 0.00 row; the period total is unchanged", () => {
    const reg = buildRegister(REGISTER_CONFIGS.purchases, sources, "2026-06-01", "2026-06-30");
    expect(reg.rowCount).toBe(2);
    expect(reg.periodAmountTotal).toBe("8000.00");
    expect(reg.rows.find((r) => r.id === "sbv")!.amount).toBe("0.00");
  });

  it("disbursements: void payment and void expense are 0.00 rows; totals unchanged", () => {
    const reg = buildRegister(REGISTER_CONFIGS.disbursements, sources, "2026-06-01", "2026-06-30");
    expect(reg.rowCount).toBe(3);
    expect(reg.periodAmountTotal).toBe("1000.00");
    expect(reg.periodEwtTotal).toBe("10.00");
    expect(reg.rows.find((r) => r.id === "payv")!.amount).toBe("0.00");
    expect(reg.rows.find((r) => r.id === "expv")!.ewt).toBe("0.00");
  });

  it("journal: every void kind shows at 0.00; the combined total counts live rows only", () => {
    const reg = buildRegister(REGISTER_CONFIGS.journal, sources, "2026-06-01", "2026-06-30");
    expect(reg.rowCount).toBe(5);
    expect(reg.periodAmountTotal).toBe("9000.00");
    expect(reg.periodEwtTotal).toBe("10.00");
  });

  it("CSV carries the void rows at 0.00 with the same totals as the screen", () => {
    const csv = registerToCsv(REGISTER_CONFIGS.purchases, buildRegister(REGISTER_CONFIGS.purchases, sources, "2026-06-01", "2026-06-30"));
    expect(csv).toContain("DOC-sbv");
    expect(csv).toContain("0.00");
    expect(csv).toContain("8000.00");
    expect(csv).not.toContain("8500.00");
  });

  it("a deleted-void SI row (audit snapshot, already 0.00) still shows exactly once", () => {
    const reg = buildRegister(REGISTER_CONFIGS.sales, [
      row({ id: "inv", kind: "BILLING", date: "2026-06-10", amount: "2000.00" }),
      row({
        id: "deleted-x",
        kind: "BILLING",
        date: "2026-06-11",
        amount: "0.00",
        ewt: null,
        particulars: "Deleted (void), SI no. INV-099",
        voided: true,
      }),
    ], "2026-06-01", "2026-06-30");
    expect(reg.rowCount).toBe(2);
    expect(reg.salesPeriodTotals!.invoicedAmount).toBe("2000.00");
    expect(reg.rows.find((r) => r.id === "deleted-x")!.ewt).toBeNull();
  });

  it("page totals do not move across a void row", () => {
    const cfg = { ...REGISTER_CONFIGS.purchases, rowsPerPage: 2 };
    const reg = buildRegister(cfg, [
      row({ id: "a", kind: "SUPPLIER_BILL", date: "2026-06-01", amount: "100.00" }),
      row({ id: "b", kind: "SUPPLIER_BILL", date: "2026-06-02", amount: "999.00", voided: true }),
      row({ id: "c", kind: "SUPPLIER_BILL", date: "2026-06-03", amount: "50.00" }),
    ], "2026-06-01", "2026-06-30");
    expect(reg.pageTotals).toHaveLength(2);
    expect(reg.pageTotals[0]!.amountTotal).toBe("100.00");
    expect(reg.pageTotals[1]!.amountTotal).toBe("50.00");
  });
});

describe("non-sales registers keep a single period total", () => {
  it("disbursements and purchases and journal wire the right sources", () => {
    const sources: BookSourceRow[] = [
      row({ id: "b", kind: "BILLING", date: "2026-06-01", amount: "10.00", ewt: "0.10" }),
      row({ id: "c", kind: "COLLECTION", date: "2026-06-02", amount: "20.00", ewt: "0" }),
      row({ id: "sb", kind: "SUPPLIER_BILL", date: "2026-06-03", amount: "30.00" }),
      row({ id: "sp", kind: "SUPPLIER_PAYMENT", date: "2026-06-04", amount: "40.00", ewt: "4.00" }),
      row({ id: "e", kind: "EXPENSE", date: "2026-06-05", amount: "50.00", ewt: "5.00" }),
    ];
    expect(buildRegister(REGISTER_CONFIGS.disbursements, sources, "2026-06-01", "2026-06-30").periodAmountTotal).toBe("90.00");
    expect(buildRegister(REGISTER_CONFIGS.purchases, sources, "2026-06-01", "2026-06-30").periodAmountTotal).toBe("30.00");
    expect(buildRegister(REGISTER_CONFIGS.journal, sources, "2026-06-01", "2026-06-30").rowCount).toBe(5);
    expect(buildRegister(REGISTER_CONFIGS.journal, sources, "2026-06-01", "2026-06-30").periodAmountTotal).toBe("150.00");
    expect(sumMoney(["0.10", "0.20", "0.30"])).toBe("0.60");
  });
});

describe("register sort — numeric-aware document number collation (findings 88, 126)", () => {
  it("orders INV-9 before INV-10 at equal date and kind", () => {
    const sources: BookSourceRow[] = [
      row({ id: "inv10", kind: "BILLING", date: "2026-06-05", amount: "10.00", documentNumber: "INV-10" }),
      row({ id: "inv9", kind: "BILLING", date: "2026-06-05", amount: "9.00", documentNumber: "INV-9" }),
      row({ id: "inv2", kind: "BILLING", date: "2026-06-05", amount: "2.00", documentNumber: "INV-2" }),
      row({ id: "inv100", kind: "BILLING", date: "2026-06-05", amount: "100.00", documentNumber: "INV-100" }),
    ];
    const reg = buildRegister(REGISTER_CONFIGS.sales, sources, "2026-06-01", "2026-06-30");
    expect(reg.rows.map((r) => r.documentNumber)).toEqual(["INV-2", "INV-9", "INV-10", "INV-100"]);
  });

  it("orders mixed prefixes numerically within each prefix at equal date and kind", () => {
    const sources: BookSourceRow[] = [
      row({ id: "or10", kind: "COLLECTION", date: "2026-06-05", amount: "10.00", documentNumber: "OR-10" }),
      row({ id: "inv10", kind: "BILLING", date: "2026-06-05", amount: "10.00", documentNumber: "INV-10" }),
      row({ id: "or9", kind: "COLLECTION", date: "2026-06-05", amount: "9.00", documentNumber: "OR-9" }),
      row({ id: "inv9", kind: "BILLING", date: "2026-06-05", amount: "9.00", documentNumber: "INV-9" }),
    ];
    const reg = buildRegister(REGISTER_CONFIGS.journal, sources, "2026-06-01", "2026-06-30");
    // Kind is the earlier tie-break (BILLING before COLLECTION); within a kind
    // the numeric suffix decides, not the raw string order.
    expect(reg.rows.map((r) => r.documentNumber)).toEqual(["INV-9", "INV-10", "OR-9", "OR-10"]);
  });

  it("keeps date and kind ahead of the document number", () => {
    const sources: BookSourceRow[] = [
      row({ id: "later", kind: "BILLING", date: "2026-06-06", amount: "1.00", documentNumber: "INV-1" }),
      row({ id: "earlier", kind: "BILLING", date: "2026-06-05", amount: "2.00", documentNumber: "INV-99" }),
    ];
    const reg = buildRegister(REGISTER_CONFIGS.sales, sources, "2026-06-01", "2026-06-30");
    expect(reg.rows.map((r) => r.documentNumber)).toEqual(["INV-99", "INV-1"]);
  });
});
