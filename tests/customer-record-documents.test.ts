// Finding 206 (Step 5 task 6.4): the customer record's Transactions tab
// carries a count and the customer Overview surfaces document numbers.
// Both come from ONE unfiltered listTransactions call in the customer page —
// the same source the Transactions tab itself lists — so the count and the
// overview can never disagree with the tab. The overview card renders
// numbers/kind/date only: no amount ever reaches it (cost fence).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(__dirname, "..", rel), "utf8");

const page = read("src/app/(app)/customers/[id]/page.tsx");
const overview = read("src/components/CustomerOverview.tsx");

describe("customer record — Transactions tab count (finding 206)", () => {
  it("the page makes one unfiltered listTransactions call for the record", () => {
    expect(page).toContain("listTransactions(owner, {}, user)");
    // Exactly one call site in the page: the count and the overview rows share it.
    expect(page.match(/listTransactions\(/g)).toHaveLength(1);
  });

  it("the Transactions tab shows the count from that same call's totalRows", () => {
    expect(page).toContain('key: "transactions", label: "Transactions", count: txnList.totalRows');
  });

  it("the sibling counted tabs keep their existing counts", () => {
    expect(page).toContain("count: docCounts.active");
    expect(page).toContain("count: addresses.filter((a) => !a.archivedAt).length");
    expect(page).toContain("count: contacts.filter((c) => c.active).length");
  });
});

describe("customer record — Overview document numbers (finding 206)", () => {
  it("the page passes the same call's first-page rows to the overview", () => {
    expect(page).toContain("recentDocs={txnList.rows.slice(0, 5)}");
  });

  it("the overview renders each document number as a link to the document", () => {
    expect(overview).toContain("Recent documents");
    expect(overview).toContain("<Link href={r.href}>{r.number}</Link>");
    expect(overview).toContain("TRANSACTION_KIND_LABELS[r.kind]");
    expect(overview).toContain("?tab=transactions");
  });

  it("the card marks void rows as void, mirroring the Transactions tab (hunt scenario 3)", () => {
    const card = overview.slice(overview.indexOf("Recent documents"));
    // The status check is the pin's anchor: removing or neutering it (the
    // mutation) must fail this test — the tab includes void rows in its
    // list, so the card marks them instead of dropping them.
    expect(card).toContain('const isVoid = r.status === "VOID";');
    expect(card).toContain("isVoid ? { opacity: 0.6 } : undefined");
    expect(card).toContain('<Chip tone="red">Void</Chip>');
    expect(card).toContain("{isVoid && (");
  });

  it("the Recent documents card renders no amount or cost figure (cost fence)", () => {
    const card = overview.slice(overview.indexOf("Recent documents"));
    expect(card).not.toContain("r.total");
    expect(card).not.toContain("supplierCost");
    expect(card).not.toContain("netMargin");
    expect(card).not.toContain("formatPeso");
  });
});
