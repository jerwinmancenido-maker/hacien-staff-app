import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COLLECTION_STATUS_LABELS, BILLING_STATUS_LABELS } from "@/lib/billing/views";
import { PO_STATUS_LABELS } from "@/lib/purchasing/status";
import { QUOTE_STATUS_LABELS } from "@/components/docs/DocParts";

// Finding 127 (Step 5 task 6.8): the SO Documents tab mixed status casings —
// collections and purchase orders rendered the raw enum ("POSTED", "SENT")
// while quote and billing rows rendered Title-case label chips. Every row
// on the tab must render through the same status-label mappings the
// quote/billing chips use. This pins the mappings for every status that can
// appear on the Documents tab and the tab's use of the shared chips.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("finding 127: Documents tab status labels", () => {
  it("collection statuses map to Title-case labels, never the raw enum", () => {
    expect(COLLECTION_STATUS_LABELS).toEqual({ POSTED: "Posted", VOID: "Void" });
  });

  it("PO statuses map to Title-case labels, never the raw enum", () => {
    expect(PO_STATUS_LABELS).toEqual({
      DRAFT: "Draft",
      APPROVED: "Approved",
      SENT: "Sent",
      PARTIALLY_RECEIVED: "Partially received",
      RECEIVED: "Received",
      CLOSED: "Closed",
      VOID: "Void",
    });
  });

  it("the quote/billing mappings the tab already used are unchanged", () => {
    expect(QUOTE_STATUS_LABELS).toEqual({ DRAFT: "Draft", SENT: "Sent", WON: "Won", LOST: "Lost", VOID: "Void" });
    expect(BILLING_STATUS_LABELS).toEqual({ OPEN: "Open", PARTIALLY_PAID: "Partially paid", PAID: "Paid", VOID: "Void" });
  });

  it("no Documents-tab label equals its raw enum key", () => {
    for (const labels of [COLLECTION_STATUS_LABELS, PO_STATUS_LABELS, QUOTE_STATUS_LABELS, BILLING_STATUS_LABELS]) {
      for (const [key, label] of Object.entries(labels)) expect(label).not.toBe(key);
    }
  });

  it("the Documents tab renders collections and POs through the shared chips, not raw status", () => {
    const src = read("src/app/(app)/sales-orders/[id]/page.tsx");
    expect(src).toContain("<CollectionStatusChip status={c.status} />");
    expect(src).toContain("<PoStatusChip status={p.status} />");
    expect(src).not.toContain("<td>{c.status}</td>");
    expect(src).not.toContain("<td>{p.status}</td>");
    // The rows that were already correct keep their chips.
    expect(src).toContain("<QuoteStatusChip status={so.quote.status} />");
    expect(src).toContain("<BillingStatusChip status={b.status} />");
  });
});
