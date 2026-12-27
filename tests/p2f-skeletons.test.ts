import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * P2-F (UI Plan v1 item #17, second half): skeletons for the rest of the
 * lists. Phase 1b covered the 4 main lists with a route-level loading.tsx
 * rendering ListSkeleton (300ms hold, base table geometry, per-page CSS
 * overrides where the R2 round measured a different shape). This file is
 * the census lock: every route under src/app/(app) is either COVERED
 * (its segment has a loading.tsx rendering ListSkeleton) or EXEMPT with a
 * recorded reason. A future list page cannot ship without a decision —
 * an unlisted route fails this test.
 */

const root = process.cwd();
const APP_DIR = join(root, "src/app/(app)");
const src = (p: string) => readFileSync(join(root, p), "utf8");

type Covered = { page: string; label: string; variant?: "cards" };

// Route (directory under src/app/(app)) -> the skeleton its loading.tsx renders.
const COVERED: Record<string, Covered> = {
  // Phase 1b originals.
  "sales-orders": { page: "sales-orders", label: "Sales orders" },
  quotes: { page: "quotes", label: "Quotes" },
  "purchase-orders": { page: "purchase-orders", label: "Purchase orders" },
  customers: { page: "customers", label: "Customers", variant: "cards" },
  // Phase 2 P2-F additions.
  approvals: { page: "approvals", label: "Approvals" },
  "billing/2307": { page: "billing-2307", label: "Billing 2307" },
  "billing/aging": { page: "billing-aging", label: "Accounts receivable aging" },
  "billing/billings": { page: "billings", label: "Billings" },
  "billing/collections": { page: "collections", label: "Collections" },
  "books/[register]": { page: "books-register", label: "Books register" },
  "books/operations": { page: "books-operations", label: "Books operations" },
  "books/profit": { page: "books-profit", label: "Books profit" },
  "books/reconciliation": { page: "books-reconciliation", label: "Books reconciliation" },
  "books/tax/2307-received": { page: "books-tax-2307-received", label: "2307 received" },
  "books/tax/calendar": { page: "books-tax-calendar", label: "Tax calendar" },
  "books/tax/ewt-withheld": { page: "books-tax-ewt-withheld", label: "EWT withheld" },
  "books/tax/income": { page: "books-tax-income", label: "Income tax worksheet" },
  "books/tax/sales-summary": { page: "books-tax-sales-summary", label: "Sales summary" },
  "cash/accounts": { page: "cash-accounts", label: "Cash accounts" },
  "cash/expenses": { page: "cash-expenses", label: "Cash expenses" },
  "cash/ledger": { page: "cash-ledger", label: "Cash ledger" },
  "cash/transfers": { page: "cash-transfers", label: "Cash transfers" },
  contacts: { page: "contacts", label: "Contacts" },
  items: { page: "items", label: "Items" },
  "items/history": { page: "items-history", label: "Item history" },
  leads: { page: "leads", label: "Leads" },
  messages: { page: "messages", label: "Messages" },
  "payables/2307": { page: "payables-2307", label: "Payables 2307" },
  "payables/aging": { page: "payables-aging", label: "Accounts payable aging" },
  "payables/payment-requests": { page: "payment-requests", label: "Payment requests" },
  "payables/payments": { page: "payables-payments", label: "Supplier payments" },
  "payables/we-owe": { page: "we-owe", label: "We owe" },
  pricelist: { page: "pricelist", label: "Pricelist" },
  receiving: { page: "receiving", label: "Receiving" },
  reminders: { page: "reminders", label: "Reminders" },
  search: { page: "search", label: "Search results" },
  "store-orders": { page: "store-orders", label: "Store orders" },
  "store-catalogue": { page: "store-catalogue", label: "Store catalogue" },
  suppliers: { page: "suppliers", label: "Suppliers", variant: "cards" },
};

// Route -> why it deliberately has no skeleton of its own.
const EXEMPT: Record<string, string> = {
  "": "Home is a dashboard, not a list page",
  account: "account form",
  "account/password": "account form",
  "account/two-step": "account form",
  audit: "redirect stub to /settings?tab=audit",
  backups: "static information page (fixed fact lists, no records)",
  billing: "section home — summary cards/tables, not a record list",
  "billing/billings/[id]": "record page — inherits the billings skeleton",
  "billing/billings/[id]/edit": "edit form — inherits the billings skeleton",
  "billing/billings/new": "create form — inherits the billings skeleton",
  "billing/booklet": "serial-slot grid register — ListSkeleton rows/cards cannot express its grid geometry",
  "billing/collections/[id]": "record page — inherits the collections skeleton",
  "billing/collections/new": "create form — inherits the collections skeleton",
  books: "section home — summary cards, not a record list",
  "store-catalogue/[id]": "record page — inherits the store-catalogue skeleton",
  "store-catalogue/by-item/[itemId]": "cross-link landing — redirects to the record or its start form",
  "store-catalogue/settings": "vocabulary editor form — inherits the store-catalogue skeleton",
  "books/tax": "section home — worksheet index, not a record list",
  cash: "section home — summary table, not a record list",
  "cash/accounts/[id]": "record page — inherits the cash-accounts skeleton",
  "cash/accounts/new": "create form — inherits the cash-accounts skeleton",
  "cash/expenses/[id]": "record page — inherits the cash-expenses skeleton",
  "cash/expenses/new": "create form — inherits the cash-expenses skeleton",
  "cash/transfers/[id]": "record page — inherits the cash-transfers skeleton",
  "cash/transfers/new": "create form — inherits the cash-transfers skeleton",
  "contacts/[id]": "record page — inherits the contacts skeleton",
  "contacts/new": "create form — inherits the contacts skeleton",
  "customers/[id]": "record page — inherits the customers skeleton (1b)",
  "customers/new": "create form — inherits the customers skeleton (1b)",
  "items/[id]": "record page — inherits the items skeleton",
  "items/duplicates": "review list — inherits the items skeleton",
  "items/compare": "compare tool — inherits the items skeleton",
  "items/import": "import form — inherits the items skeleton",
  "items/new": "create form — inherits the items skeleton",
  payables: "section home — summary tables, not a record list",
  "payables/payment-requests/new": "create form — inherits the payment-requests skeleton",
  "payables/payments/[id]": "record page — inherits the supplier-payments skeleton",
  "payables/payments/new": "create form — inherits the supplier-payments skeleton",
  "purchase-orders/[id]": "record page — inherits the purchase-orders skeleton (1b)",
  "purchase-orders/[id]/bill": "form — inherits the purchase-orders skeleton (1b)",
  "purchase-orders/[id]/edit": "edit form — inherits the purchase-orders skeleton (1b)",
  "purchase-orders/[id]/returns/new": "form — inherits the purchase-orders skeleton (1b)",
  "purchase-orders/new": "create form — inherits the purchase-orders skeleton (1b)",
  "quotes/[id]": "record page — inherits the quotes skeleton (1b)",
  "quotes/[id]/edit": "edit form — inherits the quotes skeleton (1b)",
  "quotes/new": "create form — inherits the quotes skeleton (1b)",
  "receiving/[poId]": "record page — inherits the receiving skeleton",
  "receiving/[poId]/new": "create form — inherits the receiving skeleton",
  "sales-performance": "dashboard — summary cards/tables, not a record list",
  "sales-orders/aging": "covered by the inherited sales-orders skeleton (1b)",
  "sales-orders/dispatch": "covered by the inherited sales-orders skeleton (1b)",
  "sales-orders/[id]": "record page — inherits the sales-orders skeleton (1b)",
  "sales-orders/[id]/edit": "edit form — inherits the sales-orders skeleton (1b)",
  "sales-orders/[id]/purchase-orders": "sub-list on a record page — inherits the sales-orders skeleton (1b)",
  "sales-orders/[id]/returns/new": "form — inherits the sales-orders skeleton (1b)",
  settings: "single tabbed page — its lists are tabs inside the page, no list route of its own",
  "settings/users/[id]": "record page under Settings — no users list route exists",
  "settings/users/new": "create form under Settings — no users list route exists",
  "store-orders/[id]": "record page — inherits the store-orders skeleton",
  "leads/[id]": "record page — inherits the leads skeleton",
  "pricelist/[batchId]/confirm": "review form — inherits the pricelist skeleton",
  "pricelist/[batchId]/restore": "review list — inherits the pricelist skeleton",
  "pricelist/[batchId]/operate": "operator door — inherits the pricelist skeleton",
  "supplier-pos": "redirect stub to /purchase-orders",
  "suppliers/[id]": "record page — inherits the suppliers skeleton",
  "suppliers/new": "create form — inherits the suppliers skeleton",
};

function pageRoutes(dir: string, prefix: string, out: string[]) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const route = prefix ? `${prefix}/${entry.name}` : entry.name;
    const child = join(dir, entry.name);
    if (existsSync(join(child, "page.tsx"))) out.push(route);
    pageRoutes(child, route, out);
  }
}

function loadingFiles(dir: string, out: string[]) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) loadingFiles(child, out);
    else if (entry.name === "loading.tsx") out.push(child);
  }
}

describe("P2-F skeletons for the rest of the lists (#17 second half)", () => {
  it("every (app) route is in the census — covered or exempt with a reason", () => {
    const routes: string[] = [];
    if (existsSync(join(APP_DIR, "page.tsx"))) routes.push("");
    pageRoutes(APP_DIR, "", routes);
    const decided = new Set([...Object.keys(COVERED), ...Object.keys(EXEMPT)]);
    expect(Object.keys(COVERED).filter((r) => r in EXEMPT)).toEqual([]);
    expect(routes.filter((r) => !decided.has(r))).toEqual([]);
    expect([...decided].filter((r) => !routes.includes(r))).toEqual([]);
    for (const reason of Object.values(EXEMPT)) expect(reason.length).toBeGreaterThan(0);
  });

  it("every covered list renders ListSkeleton from its own loading.tsx", () => {
    for (const [route, want] of Object.entries(COVERED)) {
      const file = join(APP_DIR, route, "loading.tsx");
      expect(existsSync(file), `${route}/loading.tsx missing`).toBe(true);
      const body = readFileSync(file, "utf8");
      expect(body).toContain('import { ListSkeleton } from "@/components/ListSkeleton"');
      expect(body).toContain(`label="${want.label}"`);
      expect(body).toContain(`page="${want.page}"`);
      if (want.variant === "cards") expect(body).toContain('variant="cards"');
      else expect(body).not.toContain("variant=");
    }
  });

  it("no exempt route grows its own loading.tsx (inheritance only, as decided)", () => {
    for (const route of Object.keys(EXEMPT)) {
      expect(existsSync(join(APP_DIR, route, "loading.tsx")), `${route} has a loading.tsx but is census-exempt`).toBe(false);
    }
  });

  it("print routes never get a skeleton", () => {
    const found: string[] = [];
    loadingFiles(join(root, "src/app/print"), found);
    expect(found).toEqual([]);
  });

  it("the shared skeleton keeps the 1b rules: 300ms hold, static shapes, status role", () => {
    const css = src("src/app/globals.css");
    // The wrapper stays invisible for the first 300ms — fast loads never flash.
    // (Task 7.1 / finding 1658: the 300ms hold is the --motion-delay token,
    // pinned at 300ms in tests/motion-tokens.test.ts.)
    expect(css).toContain("animation: skel-show var(--motion-fast) var(--motion-ease) var(--motion-delay) forwards;");
    // Reduced motion: no fade/pulse, shapes just appear.
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.skel \{\s*opacity: 1;\s*animation: none;/);
    const comp = src("src/components/ListSkeleton.tsx");
    expect(comp).toContain('role="status"');
    expect(comp).toContain("Loading…");
    expect(comp).toContain('data-page={page}');
  });
});
