import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  serialWriteInCount,
  totalPiecesText,
  type AttachmentSheet,
  type AttachmentSheetItem,
} from "@/lib/print/attachment";
import { PackingListDocument } from "@/components/docs/PackingListDocument";

// Step 5 task 8.2 (findings 168, 191, 198): the packing list's Serial
// numbers cell rendered the recorded serials or "—", with no blank
// write-in space for hand-written serials, and the sheet had no
// total-pieces line. Census of the serial states (per line, qty = the
// line's piece count — one serial per unit, as the delivery form itself
// states):
//   absent  — serials.length === 0: a ruled write-in area replaces "—".
//   partial — 0 < serials.length < qty: recorded serials print, with
//             ruled write-in lines alongside for the unrecorded rest.
//   full    — serials.length >= qty: the cell is byte-unchanged.
// Fractional / unparseable quantities are not counted per piece, so
// they carry a small generic write-in area (2 lines when nothing is
// recorded, 1 alongside recorded serials). The write-in area is capped
// at 12 lines so a large-quantity line cannot blow up pagination.
// Total pieces follows the app's own definition (DeliverySection):
// the sum of the delivery lines' quantities; a lot line counts its
// lot quantity, exactly as the delivery form counts it.

function item(overrides: Partial<AttachmentSheetItem> = {}): AttachmentSheetItem {
  return {
    description: "Widget",
    meta: null,
    qty: "1 pc",
    serials: [],
    note: null,
    isLot: false,
    parts: [],
    ...overrides,
  };
}

function sheetWith(items: AttachmentSheetItem[]): AttachmentSheet {
  return {
    deliveryId: "del-1",
    salesOrderId: "so-1",
    salesOrderNumber: "SO-2026-0001",
    quoteNumber: null,
    buyerPoNumber: null,
    codCollectionLine: null,
    drNumber: "10452",
    siNumbers: "10",
    deliveryDate: "November 21, 2026",
    receivedBy: null,
    customerName: "Acme Corporation",
    customerAddress: "123 Gate Street, Pasig",
    contactName: null,
    contactPhone: null,
    items,
    warrantyNotes: null,
    company: {
      registeredName: "HACIEN Information Technology Solutions",
      tradeName: "",
      tin: "",
      address: "",
      phone: "",
      email: "",
      website: "",
      logoUrl: null,
    },
    qrSvg: "",
    policiesUrl: "https://haciensolutions.com/policies",
    versionLine: "Policies v2.2",
    packingDisclaimer: "PACKING LIST / ATTACHMENT ONLY.",
    inputTaxDisclaimer: "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.",
    footerLine: "HACIEN Information Technology Solutions",
    footerMark: "■ HACIEN",
    missing: [],
  };
}

const writeInLines = (html: string) => html.split("pp-serial-writein-line").length - 1;
const render = (items: AttachmentSheetItem[]) =>
  renderToStaticMarkup(createElement(PackingListDocument, { sheet: sheetWith(items) }));

describe("task 8.2 — serial write-in count (print model)", () => {
  it("absent serials: one ruled line per unrecorded piece", () => {
    expect(serialWriteInCount(item({ qty: "3 pc", serials: [] }))).toBe(3);
    expect(serialWriteInCount(item({ qty: "1 pc", serials: [] }))).toBe(1);
  });

  it("partial serials: ruled lines only for the unrecorded remainder", () => {
    expect(serialWriteInCount(item({ qty: "3 pc", serials: ["SN-1"] }))).toBe(2);
    expect(serialWriteInCount(item({ qty: "4 pc", serials: ["SN-1", "SN-2", "SN-3"] }))).toBe(1);
  });

  it("fully recorded (or over-recorded) serials: no write-in lines", () => {
    expect(serialWriteInCount(item({ qty: "2 pc", serials: ["SN-1", "SN-2"] }))).toBe(0);
    expect(serialWriteInCount(item({ qty: "1 pc", serials: ["SN-1", "SN-2"] }))).toBe(0);
  });

  it("fractional quantities carry a small generic write-in area, not per-piece lines", () => {
    expect(serialWriteInCount(item({ qty: "1.50 pc", serials: [] }))).toBe(2);
    expect(serialWriteInCount(item({ qty: "1.50 pc", serials: ["SN-1"] }))).toBe(1);
  });

  it("caps the write-in area at 12 lines so pagination cannot blow up", () => {
    expect(serialWriteInCount(item({ qty: "25 pc", serials: [] }))).toBe(12);
    expect(serialWriteInCount(item({ qty: "25 pc", serials: ["SN-1"] }))).toBe(12);
  });
});

describe("task 8.2 — serial write-in rendering (three census cases)", () => {
  it("absent: the cell carries ruled write-in lines and no bare dash", () => {
    const html = render([item({ qty: "3 pc", serials: [] })]);
    expect(writeInLines(html)).toBe(3);
    expect(html).toContain("pp-serial-writein");
    expect(html).not.toContain("—</td>");
  });

  it("partial: recorded serials print with ruled lines alongside for the rest", () => {
    const html = render([item({ qty: "3 pc", serials: ["SN-1"] })]);
    expect(html).toContain("SN-1");
    expect(writeInLines(html)).toBe(2);
  });

  it("full: recorded serials print exactly as before, with no write-in area", () => {
    const html = render([item({ qty: "2 pc", serials: ["SN-1", "SN-2"] })]);
    expect(html).toContain("SN-1, SN-2");
    expect(writeInLines(html)).toBe(0);
    expect(html).not.toContain("pp-serial-writein");
  });
});

describe("task 8.2 — total-pieces line (print model)", () => {
  it("sums the line quantities of a multi-line sheet", () => {
    expect(totalPiecesText([item({ qty: "2 pc" }), item({ qty: "3 pc" }), item({ qty: "5 pc" })])).toBe("10");
  });

  it("counts a lot line by its lot quantity, like the delivery form counts pieces", () => {
    const lot = item({
      description: "ICT Bundle",
      qty: "1 lot",
      isLot: true,
      parts: [
        { description: "Laptop unit", qty: "2 pc", meta: null },
        { description: "Docking station", qty: "1 pc", meta: null },
      ],
    });
    expect(totalPiecesText([lot, item({ qty: "3 pc" })])).toBe("4");
  });

  it("keeps fractional quantities exact and strips trailing zeroes", () => {
    expect(totalPiecesText([item({ qty: "1.50 pc" }), item({ qty: "2 pc" })])).toBe("3.5");
    expect(totalPiecesText([item({ qty: "2.00 pc" })])).toBe("2");
  });

  it("renders the total-pieces line on the sheet in every census case", () => {
    for (const items of [
      [item({ qty: "3 pc", serials: [] })],
      [item({ qty: "3 pc", serials: ["SN-1"] })],
      [item({ qty: "2 pc", serials: ["SN-1", "SN-2"] }), item({ qty: "3 pc", serials: [] })],
    ]) {
      const html = render(items);
      expect(html).toContain("Total pieces");
    }
    const mixed = render([item({ qty: "2 pc", serials: ["SN-1", "SN-2"] }), item({ qty: "3 pc", serials: [] })]);
    expect(mixed).toContain("Total pieces");
    expect(mixed).toContain(">5</th>");
  });
});
