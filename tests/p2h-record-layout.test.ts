import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

const PAGES = {
  quote: "src/app/(app)/quotes/[id]/page.tsx",
  salesOrder: "src/app/(app)/sales-orders/[id]/page.tsx",
  purchaseOrder: "src/app/(app)/purchase-orders/[id]/page.tsx",
  billing: "src/app/(app)/billing/billings/[id]/page.tsx",
  collection: "src/app/(app)/billing/collections/[id]/page.tsx",
  customer: "src/app/(app)/customers/[id]/page.tsx",
  supplier: "src/app/(app)/suppliers/[id]/page.tsx",
  item: "src/app/(app)/items/[id]/page.tsx",
  contact: "src/app/(app)/contacts/[id]/page.tsx",
  transfer: "src/app/(app)/cash/transfers/[id]/page.tsx",
  expense: "src/app/(app)/cash/expenses/[id]/page.tsx",
  cashAccount: "src/app/(app)/cash/accounts/[id]/page.tsx",
  supplierPayment: "src/app/(app)/payables/payments/[id]/page.tsx",
  storeOrder: "src/app/(app)/store-orders/[id]/page.tsx",
  settingsUser: "src/app/(app)/settings/users/[id]/page.tsx",
} as const;

const page = Object.fromEntries(Object.entries(PAGES).map(([k, p]) => [k, src(p)])) as Record<keyof typeof PAGES, string>;

// P2-H #43 census (2026-12-01): every record page was checked against the
// three layout points — totals below the line items, secondary sections
// (history / attachments / notes / audit-type) inside PillTabs, full page
// width (no narrow side column). Eleven pages already matched; three did
// not — contact, cash transfer and supplier payment kept their Activity
// feed in the 320px .detail-grid side column (the supplier payment had
// tabs for everything EXCEPT Activity). Those three are rebalanced here;
// the rest are locked as already-ok so a regression re-opens this census.
describe("P2-H #43 census — pages that already matched stay matched", () => {
  it("quote / sales order / purchase order: totals render below the items", () => {
    expect(page.quote.indexOf("<ItemsTable")).toBeGreaterThan(-1);
    expect(page.quote.indexOf("<ItemsTable")).toBeLessThan(page.quote.indexOf("<TotalsBox"));
    expect(page.salesOrder.indexOf("<ItemsTable")).toBeLessThan(page.salesOrder.indexOf("<TotalsBox"));
    // The PO renders its own totals box in .totals-wrap after the items table.
    expect(page.purchaseOrder.indexOf('aria-label="PO items"')).toBeLessThan(page.purchaseOrder.indexOf("totals-wrap"));
  });

  it("document pages keep every secondary section in PillTabs", () => {
    for (const key of ["sales-orders", "conforme", "activity"] as const) {
      expect(page.quote).toContain(`key: "${key}"`);
    }
    for (const key of ["documents", "deliveries", "returns", "activity", "attachments"] as const) {
      expect(page.salesOrder).toContain(`key: "${key}"`);
    }
    for (const key of ["receiving", "bills", "match", "returns", "activity", "attachments"] as const) {
      expect(page.purchaseOrder).toContain(`key: "${key}"`);
    }
    for (const key of ["allocations", "activity", "attachments"] as const) {
      expect(page.billing).toContain(`key: "${key}"`);
      expect(page.collection).toContain(`key: "${key}"`);
    }
  });

  it("customer / supplier / item / cash pages are fully tabbed", () => {
    for (const key of ["overview", "details", "addresses", "contacts", "documents", "transactions", "balances", "activity"] as const) {
      expect(page.customer).toContain(`key: "${key}"`);
      expect(page.supplier).toContain(`key: "${key}"`);
    }
    expect(page.supplier).toContain('key: "payments"');
    for (const key of ["details", "prices", "suppliers", "used"] as const) {
      expect(page.item).toContain(`key: "${key}"`);
    }
    expect(page.expense).toContain('key: "activity"');
    expect(page.expense).toContain('key: "attachments"');
    for (const key of ["ledger", "activity", "edit"] as const) {
      expect(page.cashAccount).toContain(`key: "${key}"`);
    }
  });

  it("store order: the payment figures card sits below the lines table", () => {
    expect(page.storeOrder.indexOf('aria-label="Store order lines"')).toBeGreaterThan(-1);
    expect(page.storeOrder.indexOf('aria-label="Store order lines"')).toBeLessThan(page.storeOrder.indexOf("<dt>Amount paid</dt>"));
  });

  it("no business record page uses the narrow .detail-grid side column", () => {
    for (const [name, path] of Object.entries(PAGES)) {
      if (name === "settingsUser") continue;
      expect(page[name as keyof typeof PAGES], path).not.toContain("detail-grid");
    }
  });

  it("named exception: the settings user page keeps .detail-grid (settings shell, not a business record page)", () => {
    expect(page.settingsUser).toContain("detail-grid");
    // The class itself stays defined — the exception is deliberate, and the
    // three rebalanced pages no longer consume it.
    expect(src("src/app/globals.css")).toContain(".detail-grid {");
  });
});

describe("P2-H #43 — contact page rebalanced into tabs", () => {
  it("defaults to Details; Activity is its own tab", () => {
    expect(page.contact).toContain('const tab = rawTab === "activity" ? "activity" : "details";');
    expect(page.contact).toContain('{ key: "details", label: "Details", href: `/contacts/${id}` }');
    expect(page.contact).toContain('{ key: "activity", label: "Activity", href: `/contacts/${id}?tab=activity` }');
    expect(page.contact).toContain('{tab === "activity" && <Activity targets={[{ entityType: "Contact", ids: [id] }]} />}');
  });

  it("every pre-existing section is still present, on the Details tab", () => {
    const detailsAt = page.contact.indexOf('{tab === "details" && (');
    expect(detailsAt).toBeGreaterThan(-1);
    expect(page.contact.indexOf("<ContactForm")).toBeGreaterThan(detailsAt);
    expect(page.contact.indexOf("<h2>Marketing consent</h2>")).toBeGreaterThan(detailsAt);
    // The consent actions ride along — nothing was dropped with the grid.
    expect(page.contact).toContain("recordEmailUnsubscribeRequestAction");
    expect(page.contact).toContain("clearEmailSuppressionAction");
    expect(page.contact).toContain("completeEmailUnsubscribeRequestAction");
  });
});

describe("P2-H #43 — cash transfer page rebalanced into tabs", () => {
  it("defaults to Overview; Activity is its own tab", () => {
    expect(page.transfer).toContain('const tab = rawTab === "activity" ? "activity" : "overview";');
    expect(page.transfer).toContain('{ key: "overview", label: "Overview", href: `/cash/transfers/${id}` }');
    expect(page.transfer).toContain('{ key: "activity", label: "Activity", href: `/cash/transfers/${id}?tab=activity` }');
    expect(page.transfer).toContain('{tab === "activity" && <Activity targets={[{ entityType: "CashTransfer", ids: [id] }]} viewer={user} />}');
  });

  it("the transfer's own figures stay on the Overview tab", () => {
    const overviewAt = page.transfer.indexOf('{tab === "overview" && (');
    expect(overviewAt).toBeGreaterThan(-1);
    for (const label of ["<dt>Date</dt>", "<dt>From</dt>", "<dt>To</dt>", "<dt>Amount</dt>"]) {
      expect(page.transfer.indexOf(label)).toBeGreaterThan(overviewAt);
    }
  });
});

describe("P2-H #43 — supplier payment: Activity joins the tabs", () => {
  it("the tab resolver and the tab list both know activity", () => {
    expect(page.supplierPayment).toContain('raw === "activity"');
    expect(page.supplierPayment).toContain('{ key: "activity", label: "Activity", href: `/payables/payments/${id}?tab=activity` }');
    expect(page.supplierPayment).toContain('{tab === "activity" && (');
    expect(page.supplierPayment).toContain('<Activity targets={[{ entityType: "SupplierPayment", ids: [p.id] }]} viewer={user} />');
  });

  it("every pre-existing tab and header field is still present", () => {
    for (const key of ["overview", "allocations", "2307", "attachments"] as const) {
      expect(page.supplierPayment).toContain(`key: "${key}"`);
    }
    for (const label of ["<dt>Cash paid</dt>", "<dt>Applied to bills</dt>", "Withholding total"] as const) {
      expect(page.supplierPayment).toContain(label);
    }
    // The details card now spans the full width above the tabs — the same
    // arrangement as the billing and collection pages.
    expect(page.supplierPayment.indexOf('<div className="card">')).toBeLessThan(page.supplierPayment.indexOf("<PillTabs"));
  });
});

describe("P2-H #44 — gliding sidebar highlight", () => {
  const sidebar = src("src/components/Sidebar.tsx");
  const css = src("src/app/globals.css");
  const glideCss = css.slice(css.indexOf("Phase 2 #44"), css.indexOf(".nav-item.soon"));

  it("the component measures the active item and moves a pill by transform", () => {
    expect(sidebar).toContain('className="nav-glide"');
    expect(sidebar).toContain('nav.querySelector<HTMLElement>(".nav-item.active")');
    expect(sidebar).toContain("active.offsetTop");
    expect(sidebar).toContain("active.offsetHeight");
    expect(sidebar).toContain("transform: `translateY(${glide.top}px)`");
    expect(sidebar).toContain("height: glide.height");
  });

  it("measurement is desktop-scoped in the component as well as the CSS", () => {
    expect(sidebar).toContain('window.matchMedia("(min-width: 769px)").matches');
  });

  it("no first-paint animation: the pill is placed unarmed, armed next frame", () => {
    expect(sidebar).toContain("const [glideArmed, setGlideArmed] = useState(false);");
    expect(sidebar).toContain("requestAnimationFrame(() => setGlideArmed(true))");
    expect(sidebar).toContain('`nav-gliding${glideArmed ? " nav-glide-armed" : ""}`');
    // The transition exists only under the armed class (see CSS below).
    expect(glideCss).toContain(".nav-gliding.nav-glide-armed .nav-glide");
  });

  it("the glide is token-timed, transform-based, desktop-only in CSS", () => {
    expect(glideCss).toContain("@media (min-width: 769px)");
    expect(glideCss).toContain("position: absolute");
    expect(glideCss).toContain("background: var(--blue-tint)");
    expect(glideCss).toContain("transform var(--motion-base) var(--motion-ease)");
    expect(glideCss).toContain("height var(--motion-base) var(--motion-ease)");
    // No hard-coded durations anywhere in the glide block.
    expect(glideCss).not.toMatch(/\d+(ms|s)\b/);
    // While gliding, the item's own background steps aside (same colour,
    // one layer); colour/weight/dot styling on the item is untouched.
    expect(glideCss).toContain(".nav-gliding .nav-item.active");
    expect(glideCss).toContain("background: transparent");
    // Below desktop the pill is never displayed — phone drawer untouched.
    expect(glideCss).toContain(".nav-glide {\n  display: none;\n}");
  });

  it("reduced motion: the pill still lands, without the glide", () => {
    expect(glideCss).toContain("@media (min-width: 769px) and (prefers-reduced-motion: reduce)");
    const reduceBlock = glideCss.slice(glideCss.indexOf("prefers-reduced-motion: reduce"));
    expect(reduceBlock).toContain("transition: none");
  });
});
