import { db } from "@/lib/db";
import { getSettingsSnapshot, getSettingsVersion } from "@/lib/settings";
import { money, ymd } from "@/lib/documents/common";
import { formatDate } from "@/lib/format";
import { formatBookletNumber } from "@/lib/billing/booklet";
import { mergeCompanyLetterhead, printCompanyBlock, printFooterIdentity } from "@/lib/print/company";
import { qrSvg } from "@/lib/print/qr";
import { COD_POINT2_TEXT, resolvePaymentTerm } from "@/lib/print/terms-block";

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
  /** COD collection line for the driver (finding 190): the order's
   * structured term resolved through the same machinery as the printed
   * terms block; null for every non-COD term. */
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

/** Drop a trailing ", or by bank transfer …" clause from one sentence,
 * keeping the sentence's closing period: the packing list prints no bank
 * account (see the header note), so a collection instruction must never
 * point the receiver at one. */
const stripCodBankClause = (sentence: string): string =>
  sentence.replace(/,?\s*\bor by bank transfer\b[^.!?]*[.!?]?$/i, ".");

/** Drop a kept sentence's TRAILING payment-pointer clause (fix round 3):
 * a clause at the sentence's end, introduced by ", or" / ",or", that
 * points at a payment destination — it names a transfer, remittance,
 * deposit, bank, account or "details printed", in any phrasing (wire
 * transfer, direct deposit, fund transfer, …), not only the exact
 * "bank transfer" wording stripCodBankClause knows. The clause is cut
 * and the sentence's closing period restored, so everything before the
 * clause — including the pay-to sentence's "(against an official
 * HACIEN Sales Invoice or Collection Receipt)" parenthetical — survives
 * intact. A trailing ", or …" clause naming none of those destinations
 * is the admin's own collection wording and is left as written. */
const stripTrailingPaymentPointerClause = (sentence: string): string => {
  const match = sentence.match(/,\s*or\b[^.!?]*[.!?]?$/i);
  if (!match || match.index === undefined) return sentence;
  if (!/(transfer|remittance|deposit|bank|account|details printed)/i.test(match[0])) return sentence;
  return `${sentence.slice(0, match.index).trimEnd()}.`;
};

/** Sanitise one shape-kept sentence before it prints: the exact
 * bank-transfer strip, then the general trailing payment-pointer strip. */
const sanitiseKeptCodSentence = (sentence: string): string =>
  stripTrailingPaymentPointerClause(stripCodBankClause(sentence));

/** The two collection shapes a driver at the gate acts on (fix round 2:
 * a WHITELIST, not a trim). A sentence of the shared COD Point-2 wording
 * reaches this sheet ONLY when it matches one of these shapes
 * (case-insensitive anchors); every other sentence of that shared,
 * admin-editable paragraph — prepayment rules, standalone bank
 * pointers, admin notes — cannot reach this sheet as a sentence of its
 * own. Within a KEPT sentence the granularity is narrower (fix round 3,
 * PR #458 delta re-review 2, Finding 1): only a trailing ", or …"
 * payment-pointer clause is stripped (see
 * stripTrailingPaymentPointerClause); any other within-sentence edit to
 * a kept collection sentence is the admin's own collection wording and
 * prints as written. */
type CodCollectionShape = "proportion" | "payTo";

function codSentenceShape(sentence: string): CodCollectionShape | null {
  if (/cash on delivery/i.test(sentence) && /release of goods/i.test(sentence)) return "proportion";
  if (/pay by cash or check/i.test(sentence) && /authorized delivery representative/i.test(sentence))
    return "payTo";
  return null;
}

/** The whitelisted collection sentences of a COD Point-2 wording, in the
 * wording's own order, with each kept sentence's shape. Only the FIRST
 * sentence of each shape is kept, so a duplicated collection sentence
 * cannot print twice (fix round 3). Each kept sentence is sanitised
 * (trailing bank-transfer / payment-pointer clauses stripped) before it
 * is joined. */
function whitelistedCodSentences(codText: string): { sentence: string; shape: CodCollectionShape }[] {
  const seen = new Set<CodCollectionShape>();
  return codText
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .flatMap((sentence) => {
      const shape = codSentenceShape(sentence);
      if (!shape || seen.has(shape)) return [];
      seen.add(shape);
      return [{ sentence: sanitiseKeptCodSentence(sentence), shape }];
    });
}

/** The collection-only line of a COD Point-2 wording: its whitelisted
 * sentences joined, or "" when it holds neither collection shape. */
function collectionOnlyCodText(codText: string): string {
  return whitelistedCodSentences(codText)
    .map((kept) => kept.sentence)
    .join(" ");
}

/** The COD collection line the driver works from (finding 190): only a
 * COD-structured term produces one. Its text is derived from the COD
 * wording the printed terms machinery uses (the pinned Settings wording,
 * whose fallback is COD_POINT2_TEXT) but built by WHITELIST from that
 * wording: only its two collection sentences may print here — the full
 * Point-2 paragraph also carries a software-prepayment sentence and a
 * bank-transfer sentence pointing at an account this sheet does not
 * print (PR #458 fix rounds 1–3). When the stored wording yields fewer
 * than both collection shapes, the line falls back to the whitelist
 * extraction of COD_POINT2_TEXT, which is exactly the pinned collection
 * line. No free-text invention here. */
export function codCollectionLine(
  paymentTerms?: string | null,
  codText: string = COD_POINT2_TEXT,
): string | null {
  if (resolvePaymentTerm(paymentTerms).kind !== "COD") return null;
  const kept = whitelistedCodSentences(codText);
  const shapes = new Set(kept.map((k) => k.shape));
  if (shapes.has("proportion") && shapes.has("payTo")) return kept.map((k) => k.sentence).join(" ");
  return collectionOnlyCodText(COD_POINT2_TEXT);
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
    codCollectionLine: codCollectionLine(so.terms, settings.wording.termsPoint2Cod),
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
    company: printCompanyBlock(company, settings.wording),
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
