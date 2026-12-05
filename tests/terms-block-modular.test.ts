// Modular quote/SO terms block (lawyer & CPA sign-off 2026-11-06).
// Point 2 follows the quote's payment terms, point 3 the per-quote lead
// time, point 5 the goods/services variant, point 6 only for business
// customers, point 7 always with "past their due date" + the terms-of-sale
// line. Points keep their numbers when one is omitted.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
const FALLBACK_FOR_TEST = DEFAULT_SETTINGS.wording;
import {
  buildQuoteSoTermsPoints,
  COD_POINT2_TEXT,
  deliveryFeeLineTotal,
  deliveryFeeSentence,
  TERMS_POINT1_DELIVERY_DEFAULT,
  TERMS_POINT1_DELIVERY_FREE,
  TERMS_POINT1_DELIVERY_LEGACY,
  TERMS_POINT5_GOODS_LEGACY,
  TERMS_POINT5_SERVICES_LEGACY,
  findBlockedPaymentTerms,
  getQuoteSoTermsPoints,
  printedTermsLabel,
  quoteSoTermsPoint1,
  quoteSoTermsPoint2,
  quoteSoTermsPoint3,
  quoteSoTermsPoint5,
  resolvePaymentTerm,
  sanitizePrintedNotes,
} from "@/lib/print/terms-block";

describe("modular terms block", () => {
  it("default block is 7 points; with no terms recorded Point 2 asserts no schedule", () => {
    const points = buildQuoteSoTermsPoints({});
    expect(points).toHaveLength(7);
    expect(points[0]).toContain("1. This quotation is valid for 15 days unless the quote states otherwise.");
    expect(points[1]).toBe("2. Payment: Pay by bank transfer, check or cash, only to the account printed on this document.");
    expect(points[2]).toContain("3. Lead times are estimates, not fixed deadlines, and are subject to supplier stock.");
    expect(points[3]).toContain("4. On delivery, note any missing boxes");
    expect(points[4]).toContain("The warranty period is the manufacturer's or distributor's warranty period, and we handle the claim for you.");
    expect(points[5]).toContain("6. If you withhold tax, tell us before paying and give us a signed BIR Form 2307 upon payment.");
    expect(points[6]).toContain("7. HACIEN keeps ownership of the goods until they are fully paid.");
    expect(points[6]).toContain("Accounts unpaid past their due date are charged 24% interest a year");
    expect(points[6]).toContain("Full Terms of Sale apply: haciensolutions.com/terms-of-sale");
  });

  it("point 2 prints only the sentence matching the quote's payment terms", () => {
    expect(quoteSoTermsPoint2("50% down, 50% on delivery")).toBe(
      "Payment: 50% down payment upon order confirmation (before we place the supplier order), and 50% on delivery. Pay by bank transfer, check or cash, only to the account printed on this document.",
    );
    expect(quoteSoTermsPoint2("100% upfront (software and special orders)")).toBe(
      "Payment: 100% payment upon order confirmation, before we place the supplier or license order. Pay by bank transfer, check or cash, only to the account printed on this document.",
    );
    expect(quoteSoTermsPoint2("Net 30 (approved accounts only)")).toBe(
      "Payment: Net 30 calendar days from delivery and invoice date (for approved corporate and government accounts). Pay by bank transfer, check or cash, only to the account printed on this document.",
    );
    // Custom terms print the quote's own text + the Option 3A anti-fraud
    // sentence (lawyer ruling 2026-11-23) \u2014 never the old 50/50 fallback.
    expect(quoteSoTermsPoint2("Custom terms here")).toBe(
      "Payment: Custom terms here. Pay by bank transfer, check or cash, only to the account printed on this document (or to our authorized representative against an official HACIEN Sales Invoice or Collection Receipt).",
    );
    expect(quoteSoTermsPoint2("Custom terms here")).not.toContain("50% down payment when you order");
    // A trailing period in the custom text is not doubled.
    expect(quoteSoTermsPoint2("30% on order, balance on delivery.")).toBe(
      "Payment: 30% on order, balance on delivery. Pay by bank transfer, check or cash, only to the account printed on this document (or to our authorized representative against an official HACIEN Sales Invoice or Collection Receipt).",
    );
    // No terms recorded: Point 2 still prints, anti-fraud sentence only.
    expect(quoteSoTermsPoint2(null)).toBe(
      "Payment: Pay by bank transfer, check or cash, only to the account printed on this document.",
    );
    expect(quoteSoTermsPoint2("")).toBe(quoteSoTermsPoint2(null));
    expect(quoteSoTermsPoint2(null)).not.toContain("50% down payment when you order");
    // No variant mentions another variant's terms.
    expect(quoteSoTermsPoint2("Net 30 (approved accounts only)")).not.toContain("50% down payment upon order confirmation");
    expect(quoteSoTermsPoint2("50% down, 50% on delivery")).not.toContain("Net 30 calendar days");
  });

  it("point 3 takes the lead time in business days, or the no-figure variant", () => {
    expect(quoteSoTermsPoint3(10)).toBe(
      "Estimated lead time: 10 business days from our order confirmation and receipt of required down payment, subject to supplier stock. Lead times are estimates, not fixed deadlines. Every item is ordered for you, so an order can't be cancelled once we place the supplier order, and we don't accept change-of-mind returns. Defective, damaged or wrong items are repaired, replaced or refunded as the law requires.",
    );
    expect(quoteSoTermsPoint3(1)).toContain("Estimated lead time: 1 business days");
    expect(quoteSoTermsPoint3(null)).toBe(
      "Lead times are estimates, not fixed deadlines, and are subject to supplier stock. Every item is ordered for you, so an order can't be cancelled once we place the supplier order, and we don't accept change-of-mind returns. Defective, damaged or wrong items are repaired, replaced or refunded as the law requires.",
    );
  });

  it("point 5 has goods (5A) and services-only (5B) variants", () => {
    expect(quoteSoTermsPoint5(false)).toContain("The warranty period is the manufacturer's or distributor's warranty period");
    expect(quoteSoTermsPoint5(false)).toContain("we handle the claim for you");
    expect(quoteSoTermsPoint5(false)).toContain("dead on arrival, report it within 7 days");
    expect(quoteSoTermsPoint5(true)).toContain("Services are performed in line with the agreed scope");
    expect(quoteSoTermsPoint5(true)).toContain("report any workmanship issue within 7 days of completion");
    expect(quoteSoTermsPoint5(false)).not.toContain("specific warranty notes");
    expect(quoteSoTermsPoint5(true)).not.toContain("specific warranty notes");
  });

  it("services-only quotes skip point 4 and use 5B, keeping their numbers", () => {
    const points = buildQuoteSoTermsPoints({ isServicesOnly: true });
    expect(points).toHaveLength(6);
    expect(points.map((p) => p.split(".")[0])).toEqual(["1", "2", "3", "5", "6", "7"]);
    expect(points[3]).toContain("5. Services are performed in line with the agreed scope");
    expect(points.some((p) => p.startsWith("4."))).toBe(false);
  });

  it("private individuals skip point 6, keeping their numbers", () => {
    const points = buildQuoteSoTermsPoints({ isIndividual: true });
    expect(points).toHaveLength(6);
    expect(points.map((p) => p.split(".")[0])).toEqual(["1", "2", "3", "4", "5", "7"]);
    expect(points.some((p) => p.startsWith("6."))).toBe(false);
    expect(points[5]).toContain("7. HACIEN keeps ownership");
  });

  it("services-only + individual quotes print 1, 2, 3, 5, 7", () => {
    const points = buildQuoteSoTermsPoints({ isServicesOnly: true, isIndividual: true });
    expect(points).toHaveLength(5);
    expect(points.map((p) => p.split(".")[0])).toEqual(["1", "2", "3", "5", "7"]);
  });

  it("a full quote input combines every variant", () => {
    const points = buildQuoteSoTermsPoints({
      validityDays: 30,
      paymentTerms: "Net 30 (approved accounts only)",
      leadTimeDays: 14,
      isServicesOnly: false,
      isIndividual: false,
    });
    expect(points).toHaveLength(7);
    expect(points[0]).toContain("1. This quotation is valid for 30 days.");
    expect(points[1]).toContain("2. Payment: Net 30 calendar days from delivery and invoice date");
    expect(points[2]).toContain("3. Estimated lead time: 14 business days");
  });

  it("the validity-days wrapper keeps the default block", () => {
    const points = getQuoteSoTermsPoints(7);
    expect(points).toHaveLength(7);
    expect(points[0]).toContain("1. This quotation is valid for 7 days.");
    expect(getQuoteSoTermsPoints(null)).toHaveLength(7);
  });
});

describe("COD structured term (lawyer ruling 2026-11-23, Option 1A + 3A)", () => {
  it("resolves every stored terms string into one structured kind", () => {
    expect(resolvePaymentTerm("COD")).toEqual({ kind: "COD", customText: null });
    expect(resolvePaymentTerm("cod")).toEqual({ kind: "COD", customText: null });
    expect(resolvePaymentTerm(" COD ")).toEqual({ kind: "COD", customText: null });
    expect(resolvePaymentTerm("100% upfront (software and special orders)").kind).toBe("UPFRONT");
    expect(resolvePaymentTerm("50% down, 50% on delivery").kind).toBe("FIFTY_FIFTY");
    expect(resolvePaymentTerm("Net 30 (approved accounts only)").kind).toBe("NET30");
    expect(resolvePaymentTerm("30% on order, 70% on acceptance")).toEqual({
      kind: "CUSTOM",
      customText: "30% on order, 70% on acceptance",
    });
    expect(resolvePaymentTerm(null).kind).toBe("NONE");
    expect(resolvePaymentTerm("").kind).toBe("NONE");
  });

  it("a COD quote's Point 2 is exactly the COD constant, with no 50/50 sentence anywhere", () => {
    expect(quoteSoTermsPoint2("COD")).toBe(COD_POINT2_TEXT);
    const points = buildQuoteSoTermsPoints({ paymentTerms: "COD" });
    expect(points).toHaveLength(7);
    expect(points[1]).toBe(`2. ${COD_POINT2_TEXT}`);
    const whole = points.join("\n");
    expect(whole).not.toContain("50% down payment when you order");
    expect(whole).not.toContain("50% down payment upon order confirmation");
    expect(whole).not.toContain("50% on delivery");
  });

  it("the printed Remarks label is generated from the term", () => {
    expect(printedTermsLabel("COD")).toBe("COD");
    expect(printedTermsLabel("cod")).toBe("COD");
    expect(printedTermsLabel("Net 30 (approved accounts only)")).toBe("Net 30 (approved accounts only)");
    expect(printedTermsLabel("50% down, 50% on delivery")).toBe("50% down, 50% on delivery");
    expect(printedTermsLabel(null)).toBeNull();
    expect(printedTermsLabel("")).toBeNull();
  });

  it("free-text notes cannot carry a payment term onto the print", () => {
    expect(findBlockedPaymentTerms("Ask for Net 30 terms")).toEqual(["Net <days>"]);
    expect(findBlockedPaymentTerms("50/50 agreed, down payment first, upfront rest, COD")).toEqual([
      "50/50",
      "down payment",
      "upfront",
      "COD",
    ]);
    expect(findBlockedPaymentTerms("Deliver to Gate 3 after 5 PM")).toEqual([]);
    expect(sanitizePrintedNotes("Deliver to Gate 3. Ask for Net 30 terms.")).toBe(
      "Deliver to Gate 3. Ask for terms.",
    );
    expect(sanitizePrintedNotes("COD")).toBeNull();
    expect(sanitizePrintedNotes("Payment 50/50 agreed")).toBe("Payment agreed");
    expect(sanitizePrintedNotes("down payment received, balance upfront")).toBe("received, balance");
    // Clean notes print byte-identical.
    expect(sanitizePrintedNotes("Deliver after 5 PM, call on arrival.")).toBe(
      "Deliver after 5 PM, call on arrival.",
    );
    expect(sanitizePrintedNotes(null)).toBeNull();
    expect(sanitizePrintedNotes("")).toBeNull();
  });
});

describe("SO print terms speak as a sales order (finding 1356, task 5.6)", () => {
  const so = (input: Parameters<typeof buildQuoteSoTermsPoints>[0] = {}) =>
    buildQuoteSoTermsPoints({ ...input, documentType: "sales_order" });

  it("point 1 default validity speaks of the sales order, exactly", () => {
    expect(so()[0]).toBe(
      "1. This sales order is valid for 15 days unless the order states otherwise. Prices are in PHP. HACIEN is NON-VAT registered. No delivery fee is charged on this document; any delivery cost is at our expense. Prices of imported items may change if the exchange rate moves before we order. If they do, we will send a revised sales order first.",
    );
    expect(quoteSoTermsPoint1(15, undefined, "sales_order")).toContain(
      "This sales order is valid for 15 days unless the order states otherwise.",
    );
  });

  it("point 1 custom validity speaks of the sales order", () => {
    expect(so({ validityDays: 30 })[0]).toContain("1. This sales order is valid for 30 days.");
    expect(so({ validityDays: 30 })[0]).not.toContain("quotation");
  });

  it("point 5 goods and services variants speak of this sales order", () => {
    expect(so()[4]).toContain("The warranty period is the manufacturer's or distributor's warranty period, and we handle the claim for you.");
    expect(so()[4]).not.toContain("quotation");
    const svc = so({ isServicesOnly: true });
    const p5 = svc.find((x) => x.startsWith("5."));
    expect(p5).toContain("the agreed scope on this sales order");
    expect(p5).not.toContain("state otherwise");
    expect(p5).not.toContain("quotation");
  });

  it("no SO variant mentions a quotation, across the variant matrix", () => {
    const paymentTermsList = [
      "COD",
      "Net 30 (approved accounts only)",
      "50% down, 50% on delivery",
      "100% upfront (software and special orders)",
      "30% on order, balance on delivery",
      null,
    ];
    for (const paymentTerms of paymentTermsList) {
      for (const isIndividual of [false, true]) {
        for (const isServicesOnly of [false, true]) {
          const whole = so({ paymentTerms, isIndividual, isServicesOnly }).join("\n");
          expect(whole).not.toContain("quotation");
          expect(whole).not.toContain("the quote states");
        }
      }
    }
  });

  it("SO variant behaviour is unchanged: numbering, point 4/6 omission, COD point 2", () => {
    expect(so().map((x) => x.split(".")[0])).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(so({ isIndividual: true }).map((x) => x.split(".")[0])).toEqual(["1", "2", "3", "4", "5", "7"]);
    expect(so({ isServicesOnly: true }).map((x) => x.split(".")[0])).toEqual(["1", "2", "3", "5", "6", "7"]);
    expect(so({ paymentTerms: "COD" })[1]).toBe(`2. ${COD_POINT2_TEXT}`);
    expect(so({ paymentTerms: "Net 30 (approved accounts only)" })[1]).toBe(
      buildQuoteSoTermsPoints({ paymentTerms: "Net 30 (approved accounts only)" })[1],
    );
  });

  it("the quote variant is byte-unchanged", () => {
    expect(buildQuoteSoTermsPoints({})[0]).toBe(
      "1. This quotation is valid for 15 days unless the quote states otherwise. Prices are in PHP. HACIEN is NON-VAT registered. No delivery fee is charged on this document; any delivery cost is at our expense. Prices of imported items may change if the exchange rate moves before we order. If they do, we will send a revised quotation first.",
    );
    expect(buildQuoteSoTermsPoints({ documentType: "quote" })).toEqual(buildQuoteSoTermsPoints({}));
  });
});

describe("point 1 delivery-fee sentence follows the document's own facts (findings 159/212, task 5.9)", () => {
  const CHARGED = "A delivery fee of \u20b11,500.00 is included in the total on this document.";

  it("charged: a delivery-fee line amount prints with its amount, quote + SO", () => {
    const q = buildQuoteSoTermsPoints({ deliveryFeeAmount: "1,500.00" })[0];
    expect(q).toContain(CHARGED);
    expect(q).not.toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(q).not.toContain("quoted separately");
    const soP = buildQuoteSoTermsPoints({ deliveryFeeAmount: "1,500.00", documentType: "sales_order" })[0];
    expect(soP).toContain(CHARGED);
    expect(soP).toContain("This sales order is valid for 15 days");
    expect(soP).not.toContain("quotation");
  });

  it("free: a zero delivery-fee line prints the free sentence, quote + SO", () => {
    expect(buildQuoteSoTermsPoints({ deliveryFeeAmount: "0.00" })[0]).toContain(TERMS_POINT1_DELIVERY_FREE);
    const soP = buildQuoteSoTermsPoints({ deliveryFeeAmount: "0.00", documentType: "sales_order" })[0];
    expect(soP).toContain(TERMS_POINT1_DELIVERY_FREE);
    expect(soP).not.toContain("quoted separately");
  });

  it("no fee data: the ruled-model default sentence prints, quote + SO", () => {
    expect(buildQuoteSoTermsPoints({})[0]).toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(buildQuoteSoTermsPoints({ deliveryFeeAmount: null })[0]).toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(
      buildQuoteSoTermsPoints({ documentType: "sales_order" })[0],
    ).toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(deliveryFeeSentence(null)).toBe(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(deliveryFeeSentence("0.00")).toBe(TERMS_POINT1_DELIVERY_FREE);
  });

  it("deliveryFeeLineTotal reads only delivery-fee lines, from the document's items", () => {
    expect(deliveryFeeLineTotal([])).toBeNull();
    expect(deliveryFeeLineTotal([{ description: "Laptop i5", total: "520000.00" }])).toBeNull();
    expect(deliveryFeeLineTotal([{ description: "Delivery fee", total: "1500.00" }])).toBe("1,500.00");
    expect(deliveryFeeLineTotal([{ description: "Delivery fee", total: "0.00" }])).toBe("0.00");
    expect(deliveryFeeLineTotal([{ description: "Delivery charge (Lalamove)", total: "250.50" }])).toBe("250.50");
    expect(
      deliveryFeeLineTotal([
        { description: "Delivery fee", total: "1000.00" },
        { description: "delivery fee", total: "500.25" },
      ]),
    ).toBe("1,500.25");
    // A delivery mention in an item's detail lines is not a fee line.
    expect(deliveryFeeLineTotal([{ description: "Laptop\nDelivery fee included", total: "10.00" }])).toBeNull();
    // Lookalike descriptions are not fee lines.
    expect(deliveryFeeLineTotal([{ description: "Delivery fees and handling", total: "10.00" }])).toBeNull();
  });

  it("a settings-customised point 1 body without the default sentence prints verbatim", () => {
    const wording = {
      ...FALLBACK_FOR_TEST,
      termsPoint1Body: "Prices are in PHP. Custom body, admin-written.",
    };
    const p1 = quoteSoTermsPoint1(15, wording, "quote", "1,500.00");
    expect(p1).toContain("Custom body, admin-written.");
    expect(p1).not.toContain(CHARGED);
  });

  it("a stored body with the LEGACY pre-fix sentence derives exactly like the new-default body", () => {
    // Every settings version stored before the 159/212 fix (the current
    // latest version and every version pinned on issued documents) holds
    // this body; it must derive with no data migration.
    const legacyWording = {
      ...FALLBACK_FOR_TEST,
      termsPoint1Body: FALLBACK_FOR_TEST.termsPoint1Body.replace(
        TERMS_POINT1_DELIVERY_DEFAULT,
        TERMS_POINT1_DELIVERY_LEGACY,
      ),
    };
    expect(legacyWording.termsPoint1Body).toContain("The delivery fee is quoted separately.");
    // charged
    const charged = quoteSoTermsPoint1(15, legacyWording, "quote", "1,500.00");
    expect(charged).toContain(CHARGED);
    expect(charged).not.toContain("quoted separately");
    // free
    const free = quoteSoTermsPoint1(15, legacyWording, "quote", "0.00");
    expect(free).toContain(TERMS_POINT1_DELIVERY_FREE);
    expect(free).not.toContain("quoted separately");
    // no fee data: the legacy sentence is replaced by the current default
    const none = quoteSoTermsPoint1(15, legacyWording, "quote", null);
    expect(none).toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(none).not.toContain("quoted separately");
    // SO voice still applies over a legacy body
    const so = quoteSoTermsPoint1(15, legacyWording, "sales_order", "1,500.00");
    expect(so).toContain(CHARGED);
    expect(so).toContain("This sales order is valid for 15 days");
    expect(so).not.toContain("quoted separately");
  });

  it("a stored body containing BOTH replaceable sentences derives both (no legacy sentence survives)", () => {
    const bothWording = {
      ...FALLBACK_FOR_TEST,
      termsPoint1Body: `${FALLBACK_FOR_TEST.termsPoint1Body} ${TERMS_POINT1_DELIVERY_LEGACY}`,
    };
    expect(bothWording.termsPoint1Body).toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(bothWording.termsPoint1Body).toContain("The delivery fee is quoted separately.");
    const charged = quoteSoTermsPoint1(15, bothWording, "quote", "1,500.00");
    expect(charged).toContain(CHARGED);
    expect(charged).not.toContain("quoted separately");
  });

  it("deliveryFeeLineTotal accepts staff-typed variants: colon, dash suffixes, synonyms", () => {
    const fee = (description: string) =>
      deliveryFeeLineTotal([{ description, total: "300.00" }]);
    expect(fee("Delivery fee:")).toBe("300.00");
    expect(fee("Delivery fee - Lalamove")).toBe("300.00");
    expect(fee("Delivery fee – rush")).toBe("300.00");
    expect(fee("Delivery fee: Lalamove")).toBe("300.00");
    expect(fee("Delivery charge (Lalamove) - rush")).toBe("300.00");
    expect(fee("Delivery fees")).toBe("300.00");
    expect(fee("Shipping fee")).toBe("300.00");
    expect(fee("Shipping charge")).toBe("300.00");
    expect(fee("Shipping fees")).toBe("300.00");
    expect(fee("Shipping charges")).toBe("300.00");
    expect(fee("Freight charges")).toBe("300.00");
    expect(fee("Courier fees")).toBe("300.00");
    expect(fee("Courier charges:")).toBe("300.00");
    expect(fee("Lalamove fees")).toBe("300.00");
    expect(fee("Freight")).toBe("300.00");
    expect(fee("Freight charge")).toBe("300.00");
    expect(fee("Courier fee")).toBe("300.00");
    expect(fee("Lalamove fee")).toBe("300.00");
  });

  it("deliveryFeeLineTotal keeps adjacent bundled/lookalike lines negative", () => {
    const notFee = (description: string) =>
      deliveryFeeLineTotal([{ description, total: "10.00" }]);
    // Bundled services lines are not delivery-fee lines.
    expect(notFee("Delivery fees and handling")).toBeNull();
    expect(notFee("Delivery fee and handling")).toBeNull();
    expect(notFee("Freight and handling")).toBeNull();
    // Bare service names and other charges are not delivery charges.
    expect(notFee("Shipping")).toBeNull();
    expect(notFee("Handling fee")).toBeNull();
    expect(notFee("Delivery")).toBeNull();
  });

  it("negative fee totals never print a negative fee claim: the default sentence prints", () => {
    expect(deliveryFeeSentence("-500.00")).toBe(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(
      deliveryFeeLineTotal([{ description: "Delivery fee", total: "-500.00" }]),
    ).toBe("-500.00");
    const p1 = buildQuoteSoTermsPoints({ deliveryFeeAmount: "-500.00" })[0];
    expect(p1).toContain(TERMS_POINT1_DELIVERY_DEFAULT);
    expect(p1).not.toContain("-500");
    expect(p1).not.toContain("is included in the total");
  });

  it("fee lines netting to zero print the free sentence (the net delivery charge is zero)", () => {
    const netted = deliveryFeeLineTotal([
      { description: "Delivery fee", total: "500.00" },
      { description: "Delivery fee", total: "-500.00" },
    ]);
    expect(netted).toBe("0.00");
    expect(deliveryFeeSentence(netted)).toBe(TERMS_POINT1_DELIVERY_FREE);
  });
});

describe("point 5 states the warranty period plainly (finding 213, task 5.10)", () => {
  it("fallback goods (5A) states the manufacturer's period applies and HACIEN handles the claim, exactly", () => {
    expect(quoteSoTermsPoint5(false)).toBe(
      "The warranty period is the manufacturer's or distributor's warranty period, and we handle the claim for you. If a hardware item is dead on arrival, report it within 7 days and return shipping is free.",
    );
    // No specific period is invented: the only figure is the unchanged DOA window.
    expect(quoteSoTermsPoint5(false)).not.toMatch(/warranty period is \d/);
    expect(quoteSoTermsPoint5(false)).not.toContain("specific warranty notes");
  });

  it("fallback services (5B) drops the deferral and keeps the stated 7-day workmanship window, exactly", () => {
    expect(quoteSoTermsPoint5(true)).toBe(
      "Services are performed in line with the agreed scope on this quotation; report any workmanship issue within 7 days of completion so we can inspect and remedy the affected work.",
    );
  });

  it("a stored seeded body carrying the legacy deferral renders the new statement (quote + SO, goods + services)", () => {
    const legacyWording = {
      ...FALLBACK_FOR_TEST,
      termsPoint5Goods: TERMS_POINT5_GOODS_LEGACY,
      termsPoint5Services: TERMS_POINT5_SERVICES_LEGACY,
    };
    expect(quoteSoTermsPoint5(false, legacyWording)).toBe(quoteSoTermsPoint5(false));
    expect(quoteSoTermsPoint5(true, legacyWording)).toBe(quoteSoTermsPoint5(true));
    expect(quoteSoTermsPoint5(false, legacyWording, "sales_order")).toBe(
      quoteSoTermsPoint5(false, undefined, "sales_order"),
    );
    const soSvc = quoteSoTermsPoint5(true, legacyWording, "sales_order");
    expect(soSvc).toContain("the agreed scope on this sales order");
    expect(soSvc).not.toContain("specific warranty notes");
    expect(soSvc).not.toContain("quotation");
    const block = buildQuoteSoTermsPoints({}, legacyWording);
    expect(block[4]).toContain("The warranty period is the manufacturer's or distributor's warranty period");
    expect(block.join("\n")).not.toContain("specific warranty notes");
  });

  it("a settings-customised point 5 body containing neither clause prints verbatim", () => {
    const custom = {
      ...FALLBACK_FOR_TEST,
      termsPoint5Goods: "Custom warranty wording written by an admin.",
    };
    expect(quoteSoTermsPoint5(false, custom)).toBe("Custom warranty wording written by an admin.");
  });
});
