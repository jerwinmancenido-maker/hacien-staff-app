import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { topSearchHitLine, type TopSearchHit } from "@/lib/search/top-search";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/**
 * P2-G census lock (#42): every list page's filter bar is classified in
 * docs/p2g-list-search-census.md as the shared search-pill pattern, the
 * txn-filters family, or a recorded deliberate difference. If a page's
 * bar changes shape, this lock fails until the census is updated.
 */
describe("P2-G #42 filter-bar census lock", () => {
  const SEARCH_PILL_LISTS = [
    "src/app/(app)/customers/page.tsx",
    "src/app/(app)/suppliers/page.tsx",
    "src/app/(app)/quotes/page.tsx",
    "src/app/(app)/sales-orders/page.tsx",
    "src/app/(app)/purchase-orders/page.tsx",
    "src/app/(app)/receiving/page.tsx",
    "src/app/(app)/contacts/page.tsx",
    "src/app/(app)/items/page.tsx",
  ];

  it("shared-pattern lists lead with a search-pill form", () => {
    for (const file of SEARCH_PILL_LISTS) {
      expect(read(file), file).toContain('className="search-pill"');
    }
  });

  it("contacts and items no longer hand-roll the old search-box bar", () => {
    for (const file of ["src/app/(app)/contacts/page.tsx", "src/app/(app)/items/page.tsx"]) {
      const src = read(file);
      expect(src, file).not.toContain('className="search-box"');
      expect(src, file).not.toContain('className="toolbar" method="get"');
    }
  });

  it("contacts keeps its Show inactive toggle, as a chip in the shared shape", () => {
    const src = read("src/app/(app)/contacts/page.tsx");
    expect(src).toContain("Showing inactive");
    expect(src).toContain("Show inactive");
    expect(src).toContain('name="inactive" value="1"');
  });

  it("items keeps its Show inactive toggle and history tab on the pill form", () => {
    const src = read("src/app/(app)/items/page.tsx");
    expect(src).toContain("Showing inactive");
    expect(src).toContain('name="showInactive" value="1"');
    expect(src).toContain('name="tab" value="history"');
  });

  it("recorded deliberate differences keep their own shape", () => {
    // Exact-description lookup forms (button is the action, not a filter).
    expect(read("src/app/(app)/items/history/page.tsx")).toContain("Show history");
    expect(read("src/app/(app)/items/compare/page.tsx")).toContain("Compare");
    // Transaction family: date/select filters with explicit submit.
    expect(read("src/app/(app)/payables/payments/page.tsx")).toContain("txn-filters");
    expect(read("src/app/(app)/billing/2307/page.tsx")).toContain("txn-filters");
    expect(read("src/app/(app)/payables/2307/page.tsx")).toContain("txn-filters");
    // Billing lists ride the shared BillingListFilters component.
    expect(read("src/app/(app)/billing/billings/page.tsx")).toContain("BillingListFilters");
    expect(read("src/app/(app)/billing/collections/page.tsx")).toContain("BillingListFilters");
  });

  it("the census doc records a verdict for every classified list", () => {
    const census = read("docs/p2g-list-search-census.md");
    for (const name of ["Customers", "Suppliers", "Quotes", "Sales orders", "Purchase orders", "Receiving", "Store orders", "Billings", "Collections", "Contacts", "Items"]) {
      expect(census, name).toContain(name);
    }
  });
});

describe("P2-G #40 search rows carry amount and date", () => {
  const base: TopSearchHit = { id: "1", href: "/x/1", primary: "QT-2026-0001", secondary: "Acme Corp", status: "Sent" };

  it("joins amount and date after status, in list order", () => {
    expect(topSearchHitLine({ ...base, amount: "₱12,500.00", date: "Nov 3, 2026" })).toBe(
      "QT-2026-0001 · Acme Corp · Sent · ₱12,500.00 · Nov 3, 2026",
    );
  });

  it("shows neither when the record type has none — no placeholders", () => {
    expect(topSearchHitLine(base)).toBe("QT-2026-0001 · Acme Corp · Sent");
    expect(topSearchHitLine({ ...base, amount: "", date: "" })).toBe("QT-2026-0001 · Acme Corp · Sent");
  });

  it("the search page maps amount/date for the types that have them", () => {
    const src = read("src/app/(app)/search/page.tsx");
    expect(src).toContain("amount: formatPeso(r.contractPrice)"); // quotes + sales orders
    expect(src).toContain("amount: formatPeso(r.amount)"); // billings
    expect(src).toContain("date: day(r.invoiceDate)"); // billings use the invoice date
    expect(src).toContain("date: day(r.date)"); // quotes, SOs, POs, receiving
  });

  it("the PO amount stays behind the cost gate (null subtotal -> no amount)", () => {
    const src = read("src/app/(app)/search/page.tsx");
    expect(src).toContain("amount: r.subtotal ? formatPeso(r.subtotal) : undefined");
  });

  it("receiving hits carry a date and no amount (receiving rows have no prices)", () => {
    const src = read("src/app/(app)/search/page.tsx");
    const receivingBlock = src.slice(src.indexOf("receivingHits = takeTopSearchHits"), src.indexOf("const groups"));
    expect(receivingBlock).toContain("date: day(r.date)");
    expect(receivingBlock).not.toContain("amount:");
  });

  it("result rows wrap — the hit style has no truncation", () => {
    const css = read("src/app/globals.css");
    const hitRule = css.slice(css.indexOf(".top-search-hit {"), css.indexOf(".top-search-hit:hover"));
    expect(hitRule).toContain("display: block");
    expect(hitRule).not.toContain("text-overflow");
    expect(hitRule).not.toContain("nowrap");
  });
});

describe("P2-G #41 contacts phone format + single-meaning Status", () => {
  it("formats PH mobiles in the standard display grouping", async () => {
    const { formatPhMobileDisplay } = await import("@/lib/messaging/phone");
    expect(formatPhMobileDisplay("09171234567")).toBe("+63 917 123 4567");
    expect(formatPhMobileDisplay("+639171234567")).toBe("+63 917 123 4567");
    expect(formatPhMobileDisplay("639171234567")).toBe("+63 917 123 4567");
    expect(formatPhMobileDisplay("0917 123 4567")).toBe("+63 917 123 4567");
  });

  it("passes non-mobile values through unchanged (display only, nothing hidden)", async () => {
    const { formatPhMobileDisplay } = await import("@/lib/messaging/phone");
    expect(formatPhMobileDisplay("(02) 8555 1234")).toBe("(02) 8555 1234");
    expect(formatPhMobileDisplay("ext. 123")).toBe("ext. 123");
    expect(formatPhMobileDisplay("")).toBe("");
  });

  it("the contacts table formats the phone cell with the shared formatter", () => {
    const src = read("src/components/ContactsTable.tsx");
    expect(src).toContain("formatPhMobileDisplay(c.phone)");
  });

  it("Status means one thing: active or inactive — Main rides the Name cell", () => {
    const src = read("src/components/ContactsTable.tsx");
    const statusCell = src.slice(src.indexOf("status:"), src.indexOf("},\n        sort:"));
    expect(statusCell).toContain('c.active ? <Chip tone="green">Active</Chip> : <Chip>Inactive</Chip>');
    expect(statusCell).not.toContain("isMain");
    const nameStart = src.indexOf("name: (");
    const nameCell = src.slice(nameStart, src.indexOf("...(showOwner", nameStart));
    expect(nameCell).toContain("Main");
  });
});
