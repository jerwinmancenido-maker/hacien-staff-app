import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  billingsOverdueActionWeight,
  billsOverPoActionWeight,
  daysSinceYmd,
  pending2307ActionWeight,
  quoteActionWeight,
  receivingActionWeight,
  salesOrderActionWeight,
} from "@/lib/home/actionWeight";
import { HomeNeedsAction } from "@/components/home/HomeSections";
import type { HomeDashboard } from "@/lib/home/dashboard";

const TODAY = "2026-12-04";

describe("home needs-action weight (finding 139)", () => {
  it("ages YMD dates in whole days", () => {
    expect(daysSinceYmd("2026-12-04", TODAY)).toBe(0);
    expect(daysSinceYmd("2026-11-04", TODAY)).toBe(30);
    expect(daysSinceYmd("2026-12-10", TODAY)).toBe(-6);
  });

  it("quotes carry the summed contract price and the oldest age", () => {
    const w = quoteActionWeight(
      [
        { contractPrice: "100000.00", date: "2026-11-20" },
        { contractPrice: "2500.50", date: "2026-12-01" },
      ],
      TODAY,
      "waiting",
    );
    expect(w).toBe("₱102,500.50 · oldest 14 days waiting");
    expect(quoteActionWeight([{ contractPrice: "500.00", date: "2026-10-05" }], TODAY, "without reply")).toBe(
      "₱500.00 · oldest 60 days without reply",
    );
  });

  it("sales orders needing a PO carry amount and age", () => {
    expect(salesOrderActionWeight([{ contractPrice: "1000.00", date: "2026-12-03" }], TODAY)).toBe(
      "₱1,000.00 · oldest 1 day old",
    );
  });

  it("receiving carries ageing only — never an amount", () => {
    const w = receivingActionWeight(
      [
        { date: "2026-11-01", expectedDate: "2026-11-25" },
        { date: "2026-11-10", expectedDate: "2026-12-20" },
      ],
      TODAY,
    );
    expect(w).toBe("9 days past expected");
    expect(w).not.toContain("₱");
    expect(receivingActionWeight([{ date: "2026-11-04", expectedDate: null }], TODAY)).toBe("oldest 30 days old");
  });

  it("bills over PO carry ageing only — the excess is not in the fetched rows", () => {
    const w = billsOverPoActionWeight([{ date: "2026-11-19" }], TODAY);
    expect(w).toBe("oldest 15 days old");
    expect(w).not.toContain("₱");
  });

  it("overdue billings carry the overdue balance and the longest overdue stretch", () => {
    expect(
      billingsOverdueActionWeight("6846951.50", [{ overdue: { days: 12 } }, { overdue: { days: 45 } }]),
    ).toBe("₱6,846,951.50 · overdue up to 45 days");
    expect(billingsOverdueActionWeight("100.00", [])).toBe("₱100.00");
  });

  it("pending 2307 carries its already-computed peso sum", () => {
    expect(pending2307ActionWeight("12345.67")).toBe("₱12,345.67");
  });

  it("empty inputs stay absent, not zero-filled", () => {
    expect(quoteActionWeight([], TODAY, "waiting")).toBeUndefined();
    expect(receivingActionWeight([], TODAY)).toBeUndefined();
    expect(billsOverPoActionWeight([], TODAY)).toBeUndefined();
  });
});

describe("HomeNeedsAction rendering", () => {
  const rows = [
    {
      kind: "billingsOverdue",
      label: "Billings past due",
      count: 3,
      href: "/billing",
      detail: "₱6,846,951.50 · overdue up to 45 days",
    },
    { kind: "customersNoWithholding", label: "Withholding not set", count: 2, href: "/customers" },
  ] as unknown as HomeDashboard["actions"];

  it("renders the weight line where a row carries one, and nothing extra where it does not", () => {
    const html = renderToStaticMarkup(createElement(HomeNeedsAction, { rows, openCount: 5 }));
    expect(html).toContain("home-na-d");
    expect(html).toContain("₱6,846,951.50 · overdue up to 45 days");
    // The count-only row renders its count and no peso figure.
    const withholdingRow = html.slice(html.indexOf("Withholding not set"));
    expect(withholdingRow).not.toContain("₱");
  });

  it("renders the empty state unchanged", () => {
    const html = renderToStaticMarkup(createElement(HomeNeedsAction, { rows: [], openCount: 0 }));
    expect(html).toContain("Nothing needs action");
    expect(html).not.toContain("home-na-d");
  });
});
