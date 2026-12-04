// Cost & margin tab: basis choice, margin math, voids stay out of inputs, warnings.
// Planned and Actual share one basis: contract (before withholding) − cost.

import { describe, expect, it } from "vitest";
import {
  actualMargin,
  billExceedsPo,
  buildCostMarginSummary,
  chooseCostBasis,
  lineHasUnorderedQty,
  lineNeedsMorePo,
  sumLinkedExpenses,
  sumMoney,
  valueReceived,
  type CostMarginPoInput,
} from "@/lib/purchasing/cost-margin";

const po = (extra: Partial<CostMarginPoInput> = {}): CostMarginPoInput => ({
  id: "po1",
  number: "PO-2026-0001",
  status: "SENT",
  supplierName: "Acme",
  poTotal: "100000.00",
  receivedValue: "0.00",
  billedAmount: "0.00",
  hasBills: false,
  hasReceipts: false,
  ...extra,
});

describe("chooseCostBasis", () => {
  it("uses billed when a non-zero bill exists", () => {
    expect(chooseCostBasis(po({ billedAmount: "88000.00", hasBills: true, receivedValue: "50000.00", hasReceipts: true }))).toMatchObject({
      basis: "BILLED",
      cost: "88000.00",
      basisLabel: "Billed",
    });
  });

  it("falls back to PO total when hasBills but billed amount is ₱0.00", () => {
    expect(chooseCostBasis(po({ billedAmount: "0.00", hasBills: true, hasReceipts: true, receivedValue: "50.00", poTotal: "100000.00" }))).toEqual({
      basis: "PO_TOTAL",
      cost: "100000.00",
      basisLabel: "PO total",
    });
  });

  it("falls back to received, then PO total when there are no bills", () => {
    expect(chooseCostBasis(po({ receivedValue: "45000.00", hasReceipts: true }))).toEqual({
      basis: "RECEIVED",
      cost: "45000.00",
      basisLabel: "Received",
    });
    expect(chooseCostBasis(po())).toEqual({ basis: "PO_TOTAL", cost: "100000.00", basisLabel: "PO total" });
  });
});

describe("actualMargin", () => {
  it("uses scaled decimals only (contract − cost, % of contract)", () => {
    expect(actualMargin("540000.00", "470000.00")).toEqual({ margin: "70000.00", marginPct: "12.96" });
    expect(actualMargin("3.00", "1.00")).toEqual({ margin: "2.00", marginPct: "66.67" });
    expect(actualMargin("0.00", "10.00")).toEqual({ margin: "-10.00", marginPct: "0.00" });
    expect(actualMargin("100.00", "100.00")).toEqual({ margin: "0.00", marginPct: "0.00" });
  });
});

describe("valueReceived and sumMoney", () => {
  it("multiplies qty × unit cost with half-away rounding, no float drift", () => {
    expect(valueReceived([{ qtyReceived: "2.00", unitCost: "45000.00" }])).toBe("90000.00");
    expect(valueReceived([{ qtyReceived: "0.10", unitCost: "0.10" }, { qtyReceived: "1.00", unitCost: "0.01" }])).toBe("0.02");
    expect(sumMoney(["0.10", "0.20", "0.01"])).toBe("0.31");
  });
});

describe("warnings helpers", () => {
  it("flags SO lines still short of PO qty", () => {
    expect(lineNeedsMorePo("10.00", "0.00")).toBe(true);
    expect(lineNeedsMorePo("10.00", "9.99")).toBe(true);
    expect(lineNeedsMorePo("10.00", "10.00")).toBe(false);
    expect(lineNeedsMorePo("10.00", "12.00")).toBe(false);
  });

  it("keeps a partial line open, a full line closed, and a cancelled PO (qty 0) open", () => {
    expect(lineHasUnorderedQty({ qty: "10.00", orderedQty: "4.00" })).toBe(true);
    expect(lineHasUnorderedQty({ qty: "10.00", orderedQty: "10.00" })).toBe(false);
    expect(lineHasUnorderedQty({ qty: "10.00", orderedQty: "12.00" })).toBe(false);
    // A voided PO is not live, so its qty is not in orderedQty.
    expect(lineHasUnorderedQty({ qty: "10.00", orderedQty: "0.00" })).toBe(true);
    expect(
      lineHasUnorderedQty({
        qty: "1.00",
        orderedQty: "0.00",
        isLot: true,
        components: [
          { qty: "5.00", orderedQty: "5.00" },
          { qty: "2.00", orderedQty: "0.00" },
        ],
      }),
    ).toBe(true);
    expect(
      lineHasUnorderedQty({
        qty: "1.00",
        orderedQty: "0.00",
        isLot: true,
        components: [
          { qty: "5.00", orderedQty: "5.00" },
          { qty: "2.00", orderedQty: "2.00" },
        ],
      }),
    ).toBe(false);
  });

  it("flags when billed amount exceeds the PO total", () => {
    expect(billExceedsPo("100000.00", "100000.01")).toBe(true);
    expect(billExceedsPo("100000.00", "100000.00")).toBe(false);
    expect(billExceedsPo("100000.00", "0.00")).toBe(false);
  });
});

describe("cost state", () => {
  it("shows no incurred cost when the only figure is a PO total", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "100000.00",
      plannedCost: "0.00",
      uncoveredLineCount: 0,
      pos: [po({ poTotal: "80000.00" })],
    });
    expect(summary.costState).toBe("none");
    expect(summary.incurredCost).toBe("0.00");
    expect(summary.marginLabel).toBe("Actual margin");
    expect(summary.totalCost).toBe("80000.00");
  });

  it("labels margin so far while only some POs have a bill or a receipt", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "100000.00",
      plannedCost: "50000.00",
      uncoveredLineCount: 0,
      pos: [
        po({ hasBills: true, billedAmount: "10000.00", poTotal: "20000.00" }),
        po({ id: "b", poTotal: "30000.00" }),
      ],
    });
    expect(summary.costState).toBe("partial");
    expect(summary.marginLabel).toBe("Margin so far");
    expect(summary.incurredCost).toBe("10000.00");
    expect(summary.actual).toEqual({ margin: "90000.00", marginPct: "90.00" });
  });

  it("stays partial when a line still needs a PO", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "100.00",
      plannedCost: "40.00",
      uncoveredLineCount: 1,
      pos: [po({ hasReceipts: true, receivedValue: "40.00", poTotal: "40.00" })],
    });
    expect(summary.costState).toBe("partial");
  });

  it("is full when every PO is incurred and lines are covered", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "100.00",
      plannedCost: "40.00",
      uncoveredLineCount: 0,
      pos: [po({ hasBills: true, billedAmount: "40.00", poTotal: "40.00" })],
    });
    expect(summary.costState).toBe("full");
    expect(summary.marginLabel).toBe("Actual margin");
    expect(summary.incurredCost).toBe("40.00");
  });
});

describe("linked expenses (Phase 4 #7, L2/L5)", () => {
  it("sumLinkedExpenses counts each expense id once", () => {
    expect(
      sumLinkedExpenses([
        { id: "e1", amount: "350.00" },
        { id: "e1", amount: "350.00" },
        { id: "e2", amount: "150.50" },
      ]),
    ).toBe("500.50");
    expect(sumLinkedExpenses([])).toBe("0.00");
  });

  it("linked-only incurred shows Margin so far, planned unchanged (X1 seam)", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "5000.00",
      plannedCost: "4000.00",
      uncoveredLineCount: 0,
      pos: [],
      linkedExpenses: "350.00",
    });
    expect(summary.linkedExpenses).toBe("350.00");
    expect(summary.incurredCost).toBe("350.00");
    expect(summary.costState).toBe("partial");
    expect(summary.marginLabel).toBe("Margin so far");
    expect(summary.actual).toEqual({ margin: "4650.00", marginPct: "93.00" });
    expect(summary.planned).toEqual({ margin: "1000.00", marginPct: "20.00" });
    expect(summary.afterWithholding.margin).toBe("4650.00");
  });

  it("linked expenses add on top of PO incurred; full coverage stays full", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "1000.00",
      plannedCost: "400.00",
      uncoveredLineCount: 0,
      pos: [po({ poTotal: "400.00", hasBills: true, billedAmount: "400.00" })],
      linkedExpenses: "100.00",
    });
    expect(summary.incurredCost).toBe("500.00");
    expect(summary.costState).toBe("full");
    expect(summary.actual).toEqual({ margin: "500.00", marginPct: "50.00" });
    expect(summary.planned).toEqual({ margin: "600.00", marginPct: "60.00" });
  });

  it("no linked expenses keeps the old behaviour exactly", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "1000.00",
      plannedCost: "400.00",
      uncoveredLineCount: 0,
      pos: [po({ poTotal: "400.00" })],
    });
    expect(summary.linkedExpenses).toBe("0.00");
    expect(summary.incurredCost).toBe("0.00");
    expect(summary.costState).toBe("none");
  });

  it("renders the breakdown row only when linked expenses are present", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { SoCostMarginTab } = await import("@/components/purchasing/SoCostMarginTab");
    const withLinked = buildCostMarginSummary({
      contractPrice: "5000.00",
      plannedCost: "4000.00",
      uncoveredLineCount: 0,
      pos: [],
      linkedExpenses: "350.00",
    });
    const html = renderToStaticMarkup(createElement(SoCostMarginTab, { summary: withLinked }));
    expect(html).toContain("Delivery &amp; linked expenses");
    expect(html).toContain("350");
    const without = buildCostMarginSummary({
      contractPrice: "5000.00",
      plannedCost: "4000.00",
      uncoveredLineCount: 0,
      pos: [],
    });
    const html2 = renderToStaticMarkup(createElement(SoCostMarginTab, { summary: without }));
    expect(html2).not.toContain("Delivery &amp; linked expenses");
  });
});

describe("buildCostMarginSummary", () => {
  it("sums row costs by basis; Planned and Actual both use contract − cost", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "540000.00",
      plannedCost: "470000.00",
      uncoveredLineCount: 0,
      pos: [
        po({ id: "a", poTotal: "200000.00", hasBills: true, billedAmount: "190000.00" }),
        po({ id: "b", number: "PO-2", poTotal: "300000.00", hasReceipts: true, receivedValue: "280000.00" }),
      ],
    });
    expect(summary.rows.map((r) => r.basis)).toEqual(["BILLED", "RECEIVED"]);
    expect(summary.totalCost).toBe("470000.00");
    expect(summary.actual).toEqual({ margin: "70000.00", marginPct: "12.96" });
    expect(summary.planned).toEqual({ margin: "70000.00", marginPct: "12.96" });
    expect(summary.warnings).toEqual([]);
  });

  it("after customer withholding uses the stored per-line withholding sum", () => {
    // Contract 100_000, planned supplier cost 40_000, WH 695 → net received 99_305.
    const contract = "100000.00";
    const plannedCost = "40000.00";
    const withholding = "695.00";

    const summary = buildCostMarginSummary({
      contractPrice: contract,
      plannedCost,
      withholdingTotal: withholding,
      uncoveredLineCount: 0,
      pos: [po({ poTotal: "40000.00", hasBills: true, billedAmount: "40000.00" })],
    });

    expect(summary.totalCost).toBe("40000.00");
    expect(summary.planned).toEqual({ margin: "60000.00", marginPct: "60.00" });
    expect(summary.actual).toEqual({ margin: "60000.00", marginPct: "60.00" });
    expect(summary.afterWithholding).toEqual({
      netReceived: "99305.00",
      margin: "59305.00",
      marginPct: "59.31", // 59305 / 100000 contract, not / net received
    });
    expect(summary.costState).toBe("full");
    expect(summary.marginLabel).toBe("Actual margin");
  });

  it("emits both warnings with hints; void docs are simply never passed in", () => {
    const summary = buildCostMarginSummary({
      contractPrice: "100000.00",
      plannedCost: "80000.00",
      uncoveredLineCount: 2,
      pos: [po({ billedAmount: "150000.00", hasBills: true })],
    });
    expect(summary.warnings.map((w) => w.code)).toEqual(["LINES_WITHOUT_PO", "BILLED_OVER_PO"]);
    expect(summary.warnings[0]!.title).toBe("Some lines have no purchase order yet");
    expect(summary.warnings[0]!.hint).toMatch(/Create POs/i);
    expect(summary.warnings[1]!.title).toBe("Supplier billed more than the PO");
    expect(summary.warnings[1]!.hint).toMatch(/Match tab/i);
    expect(summary.warnings[1]!.href).toBe("/purchase-orders/po1?tab=match");
    expect(summary.rows[0]!.billedOverPo).toBe(true);
    // A void PO would not appear in `pos` (caller filters status ≠ VOID).
    expect(summary.rows.every((r) => r.status !== "VOID")).toBe(true);
  });
});
