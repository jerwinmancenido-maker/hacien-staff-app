// Task 7.18 (findings 223, 226, 582): copy consistency — source pins.
// Every assertion names the NEW settled wording; reverting any changed
// string in its source file fails the matching assertion here.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

describe("finding 223: purchase orders are the settled name (Phase 1a)", () => {
  it("TransactionsTab speaks of purchase orders, never supplier POs", () => {
    const src = read("src/components/TransactionsTab.tsx");
    expect(src).toContain("Purchase orders, receiving reports and bills are cost information.");
    expect(src).toContain("Purchase orders, receiving reports, bills and payments are filtered by the PO's contact.");
    expect(src).toContain("Purchase orders, receiving reports, bills and payments for this supplier will show here.");
    expect(src).not.toContain("Supplier POs");
  });

  it("receiving, approvals, reminders and PO list empty states use purchase orders", () => {
    expect(read("src/app/(app)/receiving/page.tsx")).toContain("Purchase orders out for delivery.");
    expect(read("src/app/(app)/purchase-orders/page.tsx")).toContain("No purchase orders yet.");
    const approvals = read("src/app/(app)/approvals/page.tsx");
    expect(approvals).toContain("No quotes or purchase orders are waiting for approval right now.");
    expect(approvals).toContain("No purchase orders are waiting for approval.");
    expect(read("src/app/(app)/reminders/page.tsx")).toContain("quotes, sales orders and purchase orders.");
    expect(read("src/app/(app)/sales-orders/page.tsx")).toContain("Needs purchase order");
  });

  it("shared labels name the kind Purchase Order (settings, transactions, reminders)", () => {
    expect(read("src/lib/settings/form.ts")).toContain('{ key: "supplierPo", label: "Purchase Orders" }');
    expect(read("src/lib/services/transactions.ts")).toContain('PURCHASE_ORDER: "Purchase Order",');
    expect(read("src/lib/services/reminders.ts")).toContain('PURCHASE_ORDER: "Purchase Order",');
  });

  it("item history, compare, cost-margin and payment copy use purchase order", () => {
    const hist = read("src/components/ItemHistoryDetail.tsx");
    expect(hist).toContain("no purchase order for this item");
    expect(hist).toContain("No purchase order price found for this item.");
    expect(read("src/app/(app)/items/compare/page.tsx")).toContain("No purchase order price found for");
    expect(read("src/app/(app)/items/page.tsx")).toContain("from quotes, sales orders and purchase orders.");
    expect(read("src/components/purchasing/SoCostMarginTab.tsx")).toContain("No purchase orders linked to this sales order yet.");
    expect(read("src/components/payables/PaymentForm.tsx")).toContain("Go to purchase orders");
    const cm = read("src/lib/purchasing/cost-margin.ts");
    expect(cm).toContain("Some lines have no purchase order yet");
    expect(cm).toContain("still need a purchase order for their full quantity.");
  });

  it("Bills over PO says what the amount is over, on the PO list and the home card", () => {
    expect(read("src/app/(app)/purchase-orders/page.tsx")).toContain("Bills over PO amount");
    const dash = read("src/lib/home/dashboard.ts");
    expect(dash).toContain('billsOverPo: "Bills over PO amount",');
    expect(dash).toContain('billsOverPo: "Supplier bills recorded against a PO add up to more than the PO total",');
  });

  it("the catalogue is Items in the editor too (no Add to Products)", () => {
    const editor = read("src/components/docs/QuoteEditor.tsx");
    expect(editor).toContain("+ Add to Items");
    expect(editor).toContain("New product — the details you added will be saved with it.");
    expect(editor).toContain('line.itemId ? "Item details" : "Add to Items"');
    expect(editor).toContain("<span>Item — search by name or SKU</span>");
    expect(editor).toContain("No item found for");
    expect(editor).not.toContain("Add to Products");
    expect(editor).not.toContain("No product found for");
    expect(read("src/app/(app)/items/page.tsx")).toContain("Items staff quote from");
  });
});

describe("finding 226: jargon expanded or glossed in place", () => {
  it("both 2307 tables expand ATC in the header", () => {
    expect(read("src/app/(app)/billing/2307/page.tsx")).toContain('<th className="col-phone-hide">ATC (Alphanumeric Tax Code)</th>');
    expect(read("src/app/(app)/payables/2307/page.tsx")).toContain("<th>ATC (Alphanumeric Tax Code)</th>");
  });

  it("the per-line withholding note spells the word out", () => {
    const parts = read("src/components/docs/DocParts.tsx");
    expect(parts).toContain("Withholding {i.withholdingRate");
    expect(parts).not.toContain("WH {i.withholdingRate");
  });

  it("the customer overview expands AR and glosses gross", () => {
    const src = read("src/components/CustomerOverview.tsx");
    expect(src).toContain("<h2>Accounts receivable aging (gross)</h2>");
    expect(src).toContain("Gross: full balances still owed, before any customer credit is applied.");
    expect(src).not.toContain("<h2>AR aging (gross)</h2>");
  });
});

describe("finding 582: the profit explainer states both bases", () => {
  it("page totals are month-dated; deal margins use any-date returns and supplier cost", () => {
    const page = read("src/app/(app)/books/profit/page.tsx");
    expect(page).toContain("The totals below count records dated in {month}");
    expect(page).toContain("Margin by deal uses a different basis");
    expect(page).toContain("returns posted on any date");
    expect(page).toContain("minus the deal&apos;s supplier cost");
    expect(page).toContain("so the deal margins do not add up to Net.");
    expect(page).not.toContain("Margin by deal is");
  });
});

describe("fix round: aging titles and picker wording (cold review findings 1-2)", () => {
  it("the aging page titles are expanded, with no bare AR/AP aging left in prose", () => {
    const billing = read("src/app/(app)/billing/aging/page.tsx");
    expect(billing).toContain('title="Accounts receivable aging"');
    expect(billing).not.toContain('title="AR aging"');
    const payables = read("src/app/(app)/payables/aging/page.tsx");
    expect(payables).toContain('title="Accounts payable aging"');
    expect(payables).not.toContain('title="AP aging"');
    const so = read("src/app/(app)/sales-orders/aging/page.tsx");
    expect(so).toContain("fully billed orders sit in accounts receivable aging.");
    expect(so).toContain("Fully billed orders sit in accounts receivable aging");
    expect(so).not.toContain("AR aging");
    const supplier = read("src/app/(app)/suppliers/[id]/page.tsx");
    expect(supplier).toContain("View accounts payable aging →");
    expect(supplier).not.toContain("View AP aging");
  });

  it("the quote picker speaks of items, not products", () => {
    const editor = read("src/components/docs/QuoteEditor.tsx");
    expect(editor).toContain('"Search by item name or SKU…"');
    expect(editor).not.toContain("Search by product name");
    expect(editor).toContain('line.itemName ?? "Linked item"');
    expect(editor).not.toContain("Linked product");
    expect(editor).toContain('aria-label="Unlink item"');
    expect(editor).toContain('title="Unlink item"');
    expect(editor).not.toContain("Unlink product");
  });
});

describe("fix round 2: aging loading skeletons and by-party headings (delta review D1-D2)", () => {
  it("the aging loading skeletons announce the expanded titles", () => {
    expect(read("src/app/(app)/billing/aging/loading.tsx")).toContain('label="Accounts receivable aging"');
    expect(read("src/app/(app)/payables/aging/loading.tsx")).toContain('label="Accounts payable aging"');
  });

  it("no slashed A/R or A/P aging form survives anywhere in src/", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(ts|tsx|css)$/.test(e.name)) files.push(full);
      }
    };
    walk(path.resolve(__dirname, "..", "src"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const content = readFileSync(f, "utf8");
      expect(content, f).not.toContain("A/R aging");
      expect(content, f).not.toContain("A/P aging");
    }
  });

  it("the billing and payables section headings name the party in full", () => {
    const billing = read("src/app/(app)/billing/page.tsx");
    expect(billing).toContain("<h2>Accounts receivable by customer</h2>");
    expect(billing).toContain('aria-label="Accounts receivable by customer"');
    expect(billing).not.toContain("AR by customer");
    const payables = read("src/app/(app)/payables/page.tsx");
    expect(payables).toContain("<h2>Accounts payable by supplier</h2>");
    expect(payables).toContain('aria-label="Accounts payable by supplier"');
    expect(payables).not.toContain("AP by supplier");
  });
});
