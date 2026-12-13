import { db } from "@/lib/db";
import { getSettingsSnapshot, getSettingsVersion } from "@/lib/settings";
import { money, ymd } from "@/lib/documents/common";
import { formatDate } from "@/lib/format";
import { formatBookletNumber } from "@/lib/billing/booklet";
import { mergeCompanyLetterhead, printCompanyBlock, printFooterIdentity } from "@/lib/print/company";
import { qrSvg } from "@/lib/print/qr";
import { resolvePaymentTerm } from "@/lib/print/terms-block";

/**
 * S-64: packing list & delivery details attachment sheet.
 *
 * This is an ATTACHMENT ONLY — never a Delivery Receipt or Sales Invoice.
 * It is computer-generated and always issued with the manual BIR DR/SI.
 * Contents: items + qty + serial numbers, warranty period/note,
 * linked manual DR and SI numbers, QR + policies URL. NO payment/bank
 * block: this sheet goes to drivers and customer receiving staff —
 * payment instructions belong on the quote/billing prints only
 * (Step 5 task 5.3, findings 53/113/131/161/197/232/177).
 * The version line uses the live policies constant (the board row's
 * "Privacy v2.2" text is stale — the live line wins).
 */

export type AttachmentSheetItem = {
  description: string;
  /** Catalog identity ("SKU x · Brand · Model") when the line links to
   * a catalog Item that carries any of the three; null for free-text
   * lines — they print exactly as before (D18). */
  meta: string | null;
  qty: string;
  serials: string[];
  note: string | null;
  /** Lot (bundle) lines print with the bold navy lot-title styling. */
  isLot: boolean;
  /** Lot components (description + qty/unit only — never supplier or
   * cost), so the receiver can check the bundle's contents on paper. */
  parts: { description: string; qty: string; meta: string | null }[];
};

export type AttachmentSheet = {
  deliveryId: string;
  salesOrderId: string;
  salesOrderNumber: string;
  /** Source quotation number (findings 173/190): the packing list is the
   * paper the receiver reconciles against the quote; null on
   * store-converted orders with no source quote. */
  quoteNumber: string | null;
  /** Buyer / customer PO reference: the sales order's own value first,
   * falling back to the source quote's. (The quote print in views.ts
   * resolves the same pair in the reverse direction — the quote's own
   * value first, then the SO's.) Null when neither carries one. */
  buyerPoNumber: string | null;
  /** COD collection line for the driver (finding 190): this sheet's own
   * pinned line (PACKING_LIST_COD_COLLECTION_LINE) when the order's
   * structured term resolves to COD; null for every non-COD term. */
  codCollectionLine: string | null;
  drNumber: string;
  siNumbers: string;
  deliveryDate: string;
  receivedBy: string | null;
  customerName: string;
  customerAddress: string | null;
  /** The order's contact person — the driver needs a name and phone
   * number on the paper at the gate. */
  contactName: string | null;
  contactPhone: string | null;
  items: AttachmentSheetItem[];
  warrantyNotes: string | null;
  company: ReturnType<typeof printCompanyBlock>;
  qrSvg: string;
  policiesUrl: string;
  versionLine: string;
  /** Print wording from the pinned Settings (Company Profile slice 2). */
  packingDisclaimer: string;
  inputTaxDisclaimer: string;
  /** @page footer identity from the pinned Settings (slice 2, census F1). */
  footerLine: string;
  footerMark: string;
  missing: string[];
};

/** Serial numbers are stored comma-separated; display them as a list. */
export function splitSerials(serialNumbers: string | null | undefined): string[] {
  if (!serialNumbers) return [];
  return serialNumbers
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Packing-list quantities print whole when they are whole ("2 pc", not
 * "2.00 pc") — the same ".00" strip the professional documents apply. */
const qtyText = (qty: { toFixed(n: number): string } | number | string, unit: string) =>
  `${money(qty).replace(/\.00$/, "")} ${unit}`;

/** Leading quantity number of a printed qty string ("3 pc" -> 3,
 * "1.50 pc" -> 1.5); null when the string carries no number. */
export function qtyNumber(qty: string): number | null {
  const n = Number.parseFloat(qty.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** Task 8.2 (findings 168/198): how many ruled write-in lines the
 * packing list's Serial numbers cell carries for hand-written serials.
 * One serial per unit (the delivery form's own rule), so a whole-piece
 * line gets one line per unrecorded piece; fully recorded lines get
 * none and print exactly as before. Fractional quantities are not
 * counted per piece — they carry a small generic write-in area
 * (2 lines when nothing is recorded, 1 alongside recorded serials).
 * Capped so a large-quantity line cannot blow up pagination. */
export const SERIAL_WRITE_IN_MAX_LINES = 12;

export function serialWriteInCount(item: { qty: string; serials: string[] }): number {
  const pieces = qtyNumber(item.qty);
  if (pieces !== null && Number.isInteger(pieces) && pieces >= 1) {
    return Math.min(Math.max(pieces - item.serials.length, 0), SERIAL_WRITE_IN_MAX_LINES);
  }
  return item.serials.length ? 1 : 2;
}

/** Task 8.2 (finding 191): the sheet's total-pieces line. Total pieces
 * follows the app's own definition (DeliverySection): the sum of the
 * delivery lines' quantities — a lot line counts its lot quantity,
 * exactly as the delivery form counts it. Formatted like the printed
 * quantities: whole numbers without decimals, fractions exact. */
export function totalPiecesText(items: { qty: string }[]): string {
  const total = items.reduce((sum, i) => sum + (qtyNumber(i.qty) ?? 0), 0);
  return String(Math.round(total * 100) / 100);
}

/** Catalog identity for a print line, in the quote editor caption's
 * format ("SKU x · Brand · Model"); null when the line links to no
 * catalog item, or the item carries none of the three fields. */
export function itemMetaText(
  item: { brand: string | null; model: string | null; sku: string | null } | null | undefined,
): string | null {
  if (!item) return null;
  const text = [item.sku ? `SKU ${item.sku}` : null, item.brand, item.model].filter(Boolean).join(" · ");
  return text || null;
}

/**
 * The packing list's dedicated COD collection line (finding 190) —
 * a PINNED constant owned by this sheet alone.
 *
 * It is NOT derived from the shared, admin-editable Settings Point-2
 * COD wording. PR #458 fix rounds 1\u20133 derived it from that wording
 * (blacklist filter \u2192 sentence whitelist \u2192 whitelist + clause
 * strip); three cold delta re-reviews each found the next variation of
 * the same harm, because the Point-2 paragraph is free text written
 * for documents where the bank account prints \u2014 every sanitiser of
 * it leaves the next paraphrase able to point this sheet's receiver at
 * payment details this sheet does not print. The re-derived fix: the
 * line below is the whole mechanism. It prints exactly as written when
 * the order's structured term resolves to COD, and the Settings
 * wording no longer feeds this sheet's COD line at all.
 */
export const PACKING_LIST_COD_COLLECTION_LINE =
  "Payment: 100% Cash on Delivery (COD) upon release of goods (checks clear before payment is final). " +
  "Pay by cash or check payable to the name on this document only to our authorized delivery representative " +
  "(against an official HACIEN Sales Invoice or Collection Receipt).";

/** The COD collection line the driver works from (finding 190): only a
 * COD-structured term produces one, and it is always this sheet's own
 * pinned line above \u2014 never text derived from the Settings wording. */
export function codCollectionLine(paymentTerms?: string | null): string | null {
  if (resolvePaymentTerm(paymentTerms).kind !== "COD") return null;
  return PACKING_LIST_COD_COLLECTION_LINE;
}

/** First non-blank of two optional print values, trimmed ("" and
 * whitespace-only count as absent, so a blank stored value never
 * suppresses the fallback); null when both are blank. */
export function firstNonEmpty(
  primary: string | null | undefined,
  fallback: string | null | undefined,
): string | null {
  return primary?.trim() || fallback?.trim() || null;
}

/** SI numbers for the title line: linked manual SI numbers, or a blank when none yet. */
export function formatSiNumbers(invoiceNos: string[]): string {
  const nos = invoiceNos.map((n) => n.trim()).filter(Boolean);
  return nos.length ? nos.join(", ") : "___";
}

export async function getAttachmentSheetModel(deliveryId: string): Promise<AttachmentSheet | null> {
  const delivery = await db.delivery.findUnique({
    where: { id: deliveryId },
    include: {
      items: {
        orderBy: { id: "asc" },
        include: {
          salesOrderItem: {
            select: {
              description: true,
              unit: true,
              isLot: true,
              quoteItemId: true,
              // Same select shape as the print lot-components include in
              // views.ts: description + qty + unit only — supplier and
              // cost never reach this sheet. D18 adds the component's
              // catalog identity (brand/model/SKU) so the receiver can
              // match the physical item to the catalog.
              components: {
                where: { removedAt: null },
                orderBy: { sortOrder: "asc" },
                select: {
                  description: true,
                  qty: true,
                  unit: true,
                  item: { select: { brand: true, model: true, sku: true } },
                },
              },
            },
          },
        },
      },
      salesOrder: {
        select: {
          id: true,
          number: true,
          settingsVersionId: true,
          deliveryAddress: true,
          terms: true,
          buyerPoNo: true,
          customer: { select: { name: true, address: true } },
          contact: { select: { name: true, phone: true } },
          quote: { select: { number: true, buyerPoNo: true, deliveryNotes: true, warrantyNotes: true } },
        },
      },
    },
  });
  if (!delivery || delivery.voidedAt) return null;
  const so = delivery.salesOrder;
  // D18: an SO line carries no catalog link of its own — it reaches its
  // Item through the quote line it was copied from at conversion
  // (quoteItemId → QuoteItem.item). Lot components link directly (the
  // select above). Lines with no link, or items with no brand/model/SKU,
  // print no meta line.
  const quoteItemIds = [
    ...new Set(delivery.items.map((i) => i.salesOrderItem.quoteItemId).filter((v): v is string => Boolean(v))),
  ];
  const quoteItems = quoteItemIds.length
    ? await db.quoteItem.findMany({
        where: { id: { in: quoteItemIds } },
        select: { id: true, item: { select: { brand: true, model: true, sku: true } } },
      })
    : [];
  const itemByQuoteItemId = new Map(quoteItems.map((qi) => [qi.id, qi.item]));
  const latest = await getSettingsSnapshot();
  const pinned = so.settingsVersionId ? await getSettingsVersion(so.settingsVersionId) : null;
  const settings = (pinned ?? latest).settings;
  const company = mergeCompanyLetterhead(pinned?.settings.company, latest.settings.company);
  const billings = await db.billing.findMany({
    where: { salesOrderId: so.id, status: { not: "VOID" } },
    select: { invoiceNo: true },
    orderBy: { invoiceDate: "asc" },
  });
  const warrantyNotes = so.quote?.warrantyNotes?.trim() || settings.print.warrantyNotes?.trim() || null;
  const footerIdentity = printFooterIdentity(company, settings.identity);
  return {
    deliveryId: delivery.id,
    salesOrderId: so.id,
    salesOrderNumber: so.number,
    quoteNumber: so.quote?.number ?? null,
    buyerPoNumber: firstNonEmpty(so.buyerPoNo, so.quote?.buyerPoNo),
    codCollectionLine: codCollectionLine(so.terms),
    drNumber: delivery.drNumber,
    siNumbers: formatSiNumbers(billings.map((b) => formatBookletNumber(b.invoiceNo))),
    deliveryDate: formatDate(new Date(ymd(delivery.deliveryDate)!)),
    receivedBy: delivery.receivedBy,
    customerName: so.customer.name,
    // F22: the address the goods go to is the SO's chosen delivery
    // address (stored at conversion) — the customer's legacy free-text
    // address is only a fallback. Using the customer field alone left
    // the packing list's Delivery address blank ("—") whenever that
    // field was empty, even with a full address on the order.
    customerAddress: so.deliveryAddress ?? so.customer.address,
    contactName: so.contact?.name ?? null,
    contactPhone: so.contact?.phone ?? null,
    items: delivery.items.map((i) => ({
      description: i.salesOrderItem.description,
      meta: itemMetaText(i.salesOrderItem.quoteItemId ? itemByQuoteItemId.get(i.salesOrderItem.quoteItemId) : null),
      qty: qtyText(i.qty, i.salesOrderItem.unit),
      serials: splitSerials(i.serialNumbers),
      note: i.note,
      isLot: i.salesOrderItem.isLot,
      parts: i.salesOrderItem.components.map((c) => ({
        description: c.description,
        qty: qtyText(c.qty, c.unit),
        meta: itemMetaText(c.item),
      })),
    })),
    warrantyNotes,
    company: printCompanyBlock(company, settings.wording, settings.taxYear),
    qrSvg: await qrSvg(settings.identity.policiesUrl),
    policiesUrl: settings.identity.policiesUrl,
    versionLine: settings.identity.policyVersionLine,
    packingDisclaimer: settings.wording.packingListDisclaimer,
    inputTaxDisclaimer: settings.wording.inputTaxDisclaimer,
    footerLine: footerIdentity.line,
    footerMark: footerIdentity.mark,
    missing: [],
  };
}
