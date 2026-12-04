import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Phase 3 #56 (P3-B): wide list tables become cards at phone width through
// ONE shared mechanism — .phone-cards on the table wrap + data-label on
// every cell (the Quotes list treatment, generalised). These tests pin the
// mechanism and every converted list, so a future list cannot quietly
// rejoin the sideways-scroll family and a converted list cannot lose a
// field to a phone demotion class.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const cardBlock = () => {
  const css = read("src/app/globals.css");
  const start = css.indexOf("/* Phone card lists (Phase 3 #56)");
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("/* Quotes list at phone width."));
};

describe("phone card lists — the shared mechanism", () => {
  it("globals.css carries the card block inside the 640px media query", () => {
    const block = cardBlock();
    expect(block).toContain("@media (max-width: 640px)");
    expect(block).toContain(".phone-cards table.list {\n    min-width: 0;");
    expect(block).toContain(".phone-cards table.list thead {");
    expect(block).toContain("clip: rect(0, 0, 0, 0);");
    expect(block).toContain("grid-template-columns: minmax(0, 1fr) max-content;");
    expect(block).toContain("content: attr(data-label);");
  });

  it("lifts phone/tablet demotions inside cards so no field is dropped", () => {
    const block = cardBlock();
    expect(block).toContain(".phone-cards table.list tbody td.col-phone-hide,");
    expect(block).toContain(".phone-cards table.list tbody td.col-tab-hide {");
    expect(block).toContain("max-width: none;");
  });

  it("DataTable stamps every cell with its column label", () => {
    const src = read("src/components/DataTable.tsx");
    expect(src).toContain("data-label={c.label || undefined}");
  });
});

describe("phone card lists — converted surfaces", () => {
  const datatablePages: Array<[string, string]> = [
    ["src/app/(app)/sales-orders/page.tsx", "so-list-table phone-cards"],
    ["src/app/(app)/purchase-orders/page.tsx", 'wrapClassName="phone-cards midband-cards"'],
    ["src/app/(app)/receiving/page.tsx", 'wrapClassName="phone-cards"'],
    ["src/app/(app)/items/page.tsx", 'wrapClassName="phone-cards"'],
    ["src/app/(app)/messages/page.tsx", 'wrapClassName="phone-cards"'],
    ["src/components/ContactsTable.tsx", 'wrapClassName="phone-cards"'],
    ["src/app/(app)/settings/AuditLogTab.tsx", "audit-log-table phone-cards"],
  ];
  for (const [file, needle] of datatablePages) {
    it(`${file} opts its list into phone cards`, () => {
      expect(read(file)).toContain(needle);
    });
  }

  const handRolled: Array<[string, string[]]> = [
    ["src/app/(app)/approvals/page.tsx", ['data-label="Why it needs approval"', 'data-label="Sent by"']],
    ["src/app/(app)/billing/collections/page.tsx", ['data-label="Status"', 'data-label="Received"', 'data-label="Method"', 'data-label="Receipt"']],
    ["src/app/(app)/billing/billings/page.tsx", ['data-label="Booklet no."', 'data-label="Amount"', 'data-label="Balance"', 'data-label="Status"']],
    ["src/app/(app)/payables/payments/page.tsx", ['data-label="Paid"', 'data-label="EWT"', 'data-label="Status"']],
    ["src/app/(app)/payables/we-owe/page.tsx", ['data-label="Left to pay"']],
    ["src/app/(app)/payables/payment-requests/page.tsx", ['data-label="Supplier / bill"', 'data-label="Pay by"']],
    ["src/app/(app)/cash/accounts/page.tsx", ['data-label="Balance"', 'data-label="Status"']],
    ["src/app/(app)/cash/expenses/page.tsx", ['data-label="Payee"', 'data-label="Status"']],
    ["src/app/(app)/cash/transfers/page.tsx", ['data-label="From"', 'data-label="To"']],
    ["src/app/(app)/cash/ledger/page.tsx", ['data-label="Balance"', 'data-label="Description"']],
    ["src/app/(app)/store-orders/page.tsx", ['data-label="Amount paid"', 'data-label="Gateway"', 'data-label="Status"']],
  ];
  for (const [file, labels] of handRolled) {
    it(`${file} renders phone cards with labelled cells`, () => {
      const src = read(file);
      expect(src).toContain("table-wrap phone-cards");
      for (const label of labels) expect(src).toContain(label);
    });
  }
});

describe("books registers — the generalised F1 demotion (P3-B fit fix)", () => {
  it("particulars demotes off at phone width on every register", () => {
    const src = read("src/components/books/BooksRegisterTable.tsx");
    expect(src).toContain('if (c.key === "particulars") return "col-phone-hide";');
  });

  it("date demotes off on every register, and party caps instead of running wide", () => {
    const src = read("src/components/books/BooksRegisterTable.tsx");
    expect(src).toContain('if (c.key === "date") return "col-phone-hide";');
    expect(src).toContain('if (c.key === "party") return "col-phone-cap";');
  });
});
