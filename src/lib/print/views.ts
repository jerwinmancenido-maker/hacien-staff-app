// Build ProfessionalPrintModel for every printable document.
// Customer docs omit supplier/cost/margin; supplier docs omit customer sell prices.

import { db } from "@/lib/db";
import { formatDate, formatDateTime, isoDate, manilaToday } from "@/lib/format";
import { formatBookletNumber, formatSerialDisplay } from "@/lib/billing/booklet";
import { money, ymd } from "@/lib/documents/common";
import { getSettingsSnapshot, getSettingsVersion } from "@/lib/settings";
import { customerBlockAddress, suggestedDeliveryAddress } from "@/lib/services/addresses";
import { formatAddress } from "@/lib/addresses/format";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "@/lib/billing/aging";
import { getStatement } from "@/lib/billing/views";
import { fromScaled, toScaled } from "@/lib/quotes/calc";
import { COLLECTION_METHOD_LABELS } from "@/lib/validation/billing";
import { PAYMENT_METHOD_LABELS } from "@/lib/validation/payables";
import { canSeeCosts, ForbiddenError, type PermissionUser } from "@/lib/permissions";
import type { WithholdingSnapshot } from "@/lib/quotes/calc";
import { snapshotList } from "@/lib/services/withholding";
import { amountInWords } from "./amount-in-words";
import { printablePersonName, printablePosition } from "./signatory";
import {
  companyContactLine,
  mergeCompanyLetterhead,
  missingCompanyPrintFields,
  paperSizeFromSettings,
  paymentInstructionsFromSettings,
  printCompanyBlock,
  printFooterIdentity,
  watermarkForStatus,
} from "./company";
import { qrSvg } from "./qr";
import {
  buildQuoteSoTermsPoints,
  deliveryFeeLineTotal,
  humanPaymentTermsLabel,
  printedTermsLabel,
  sanitizePrintedNotes,
} from "./terms-block";
import { buildPaymentSchedule } from "./payment-schedule";
import { validityDaysFromDates } from "@/lib/quotes/validity";
import { HIDE_STATUS_ON_PRINT, taxFooterLines, THANK_YOU, type PrintDocKind } from "./tax-wording";
import { defaultQuoteTermsText } from "./quote-terms";
import type { ProfessionalPrintModel, PrintLineItem, PrintLotPart, PrintMoneyLine, PrintSignatory } from "./types";

function assertCosts(viewer: PermissionUser) {
  if (!canSeeCosts(viewer)) throw new ForbiddenError();
}

/** Split a stored description into title + optional detail line (first newline). */
function splitDescription(raw: string): { description: string; detail: string | null } {
  const parts = raw.split(/\n/);
  const description = (parts[0] ?? "").trim() || raw;
  const detail = parts.slice(1).join("\n").trim() || null;
  return { description, detail };
}

/** S-70: quote signatures — Prepared by (name, position, uploaded
    signature); Conforme stays a blank line. The approval itself (who
    approved, and when) is INTERNAL ONLY and never prints — owner
    decision 2026-11-09 after Release 4 went live; the approval still
    shows on the in-app record, and an approved quote still carries the
    "System-generated and approved" note (no name, no date). */
function quoteSignatories(
  preparer: { id: string; name: string; position: string | null; signatureStorageKey: string | null },
): PrintSignatory[] {
  return [
    {
      role: "Prepared by",
      name: printablePersonName(preparer.name),
      position: printablePosition(preparer.position),
      signatureUrl: preparer.signatureStorageKey ? `/files/user-signature/${preparer.id}` : null,
    },
    { role: "Conforme", name: null },
  ];
}

function customerSignatories(preparedName: string | null): PrintSignatory[] {
  return [
    { role: "Prepared by", name: printablePersonName(preparedName), position: null },
    { role: "Conforme", name: null },
  ];
}

/**
 * Totals for customer quotes/SOs: the Total (contract price) only.
 * A Subtotal row used to print above it with the same amount — removed
 * 2026-11-09 at the owner's call: nothing ever prints between the two,
 * so the Subtotal only duplicated the Total.
 * Withholding is office math — never printed (no Less/Net/WHT/ATC/%).
 * Amount in words must match this printed Total.
 * Collection acknowledgements separately list EWT actually applied to cash.
 */
export function customerMoneyTotals(opts: {
  contractPrice: string;
  withholdingTotal: string;
  netReceived: string;
  withholding: WithholdingSnapshot[];
}): PrintMoneyLine[] {
  void opts.withholdingTotal;
  void opts.netReceived;
  void opts.withholding;
  const total = opts.contractPrice;
  return [{ label: "Total", amount: total, emphasize: true }];
}

const day = (ymdStr: string | null | undefined) =>
  ymdStr ? formatDate(new Date(`${ymdStr}T00:00:00.000Z`)) : "—";

/** F19: a statement's header date is TODAY in Manila — ymd(new Date()) is the UTC day, so early-morning prints showed yesterday's date. */
const manilaDay = () => day(isoDate(manilaToday()));

/** F19: words for a statement balance. A credit balance reads as the amount in the party's favour, not "Negative … Pesos". */
function statementWords(balance: string): string {
  return balance.startsWith("-") ? `${amountInWords(balance.slice(1))} (credit balance)` : amountInWords(balance);
}

/**
 * Letterhead for professional prints.
 *
 * Quote / SO (pinned settingsVersionId): each company letterhead field uses the
 * pinned value when non-blank, otherwise the current Settings value — so a blank
 * TIN/address filled in later still prints, but an issued rename/TIN change does
 * not rewrite older documents on reprint.
 *
 * Billing / collection / statements / PO path via this helper with no pin: current
 * Settings only. Print options (paper, banks, notes) still prefer the pin when set.
 */
async function letterhead(settingsVersionId?: string | null) {
  const latest = await getSettingsSnapshot();
  const pinned = settingsVersionId ? await getSettingsVersion(settingsVersionId) : null;
  const company = mergeCompanyLetterhead(pinned?.settings.company, latest.settings.company);
  const effective = (pinned ?? latest).settings;
  const print = effective.print;
  return {
    company: printCompanyBlock(company, effective.wording, effective.taxYear),
    print,
    quotes: effective.quotes,
    identity: effective.identity,
    wording: effective.wording,
    footerIdentity: printFooterIdentity(company, effective.identity),
    contactLine: companyContactLine(company),
    paperSize: paperSizeFromSettings(print),
    missing: missingCompanyPrintFields(company),
    rawCompany: company,
  };
}

async function baseFooter(
  kind: PrintDocKind,
  letter: Awaited<ReturnType<typeof letterhead>>,
  opts: { thankYou?: boolean; includePayment?: boolean; qr?: boolean } = {},
): Promise<
  Pick<
    ProfessionalPrintModel,
    | "taxLines"
    | "thankYou"
    | "thankYouText"
    | "pageFooterLine"
    | "pageFooterMark"
    | "paymentInstructions"
    | "contactLine"
    | "qrSvg"
    | "termsUrl"
    | "paperSize"
  >
> {
  const showQr = opts.qr === true;
  return {
    paperSize: letter.paperSize,
    taxLines: taxFooterLines(kind, { wording: letter.wording }),
    thankYou: opts.thankYou ?? false,
    thankYouText: opts.thankYou ? letter.wording.thankYou : null,
    pageFooterLine: letter.footerIdentity.line,
    pageFooterMark: letter.footerIdentity.mark,
    paymentInstructions: opts.includePayment ? paymentInstructionsFromSettings(letter.print) : undefined,
    contactLine: letter.contactLine,
    qrSvg: showQr ? await qrSvg(letter.identity.policiesUrl) : null,
    termsUrl: showQr ? letter.identity.policiesUrl : null,
  };
}

const itemRow = (
  i: { description: string; detail?: string | null; qty: string; unit: string; unitPrice: string; amount: string; components?: PrintLotPart[] },
): PrintLineItem => i;

/** Print include for a line's lot components: description + own qty/unit,
 * in order. Never cost or supplier — those must not reach a print model. */
const lotComponentsInclude = {
  where: { removedAt: null },
  orderBy: { sortOrder: "asc" },
  select: { description: true, qty: true, unit: true },
} as const;

/**
 * Lot parts for a print; undefined for normal lines. Each component's
 * description splits like a line's: first line = the part title, the rest
 * = its spec lines.
 */
const lotComponentParts = (
  isLot: boolean,
  components: readonly { description: string; qty: { toFixed(n: number): string } | number | string; unit: string }[],
): PrintLotPart[] | undefined =>
  isLot && components.length > 0
    ? components.map((c) => {
        const { description, detail } = splitDescription(c.description);
        return {
          title: description,
          specs: detail ? detail.split("\n").map((x) => x.trim()).filter(Boolean) : [],
          qty: money(c.qty),
          unit: c.unit,
        };
      })
    : undefined;

/**
 * Optional mid-lines + Total. With no mid-lines the Total stands alone —
 * a Subtotal row above it would print the same amount twice (removed
 * 2026-11-09 at the owner's call). With mid-lines, the Subtotal returns
 * as their base.
 * The Total amount always equals `subtotal` — amounts in `extra` are listed but do not change Total.
 */
export function moneyTotals(
  subtotal: string,
  extra: PrintMoneyLine[] = [],
  totalLabel = "Total",
): PrintMoneyLine[] {
  if (extra.length === 0) return [{ label: totalLabel, amount: subtotal, emphasize: true }];
  return [{ label: "Subtotal", amount: subtotal }, ...extra, { label: totalLabel, amount: subtotal, emphasize: true }];
}

// ---------------------------------------------------------------------------
// Quote / Sales order
// ---------------------------------------------------------------------------

export async function getQuotePrintModel(id: string): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  const q = await db.quote.findUnique({
    where: { id },
    include: {
      items: {
        where: { removedAt: null },
        orderBy: { sortOrder: "asc" },
        include: { components: lotComponentsInclude },
      },
      customer: true,
      contact: { select: { name: true, email: true, phone: true } },
      createdBy: { select: { id: true, name: true, position: true, signatureStorageKey: true } },
      preparedBy: { select: { id: true, name: true, position: true, signatureStorageKey: true } },
    },
  });
  if (!q) return null;
  // The buyer's PO usually arrives at conversion and is stored on the
  // sales order only — the quote record stays null. Reprints of the
  // quotation (the customer's acceptance paper) fall back to the
  // converted order's number so the reference is not lost.
  const buyerPoNo =
    q.buyerPoNo ??
    (await db.salesOrder.findFirst({ where: { quoteId: q.id }, select: { buyerPoNo: true } }))?.buyerPoNo ??
    null;
  const letter = await letterhead(q.settingsVersionId);
  const total = money(q.contractPrice);
  const withholding = snapshotList(q.withholding);
  // Preparer picker: the chosen preparer, else the creator.
  const preparer = q.preparedBy ?? q.createdBy;
  const footer = await baseFooter("quote", letter, { thankYou: true, includePayment: true, qr: true });
  const billingAddress = await customerBlockAddress(q.customer);
  // The quote's own pick wins: its text was snapshotted at save time, so
  // later edits to the customer's address record don't change reprints.
  const deliveryAddress = q.deliveryAddressText?.trim() ? q.deliveryAddressText : await suggestedDeliveryAddress(q.customer);
  const validityDays = validityDaysFromDates(q.date, q.validUntil);
  const doc: ProfessionalPrintModel = {
    kind: "quote",
    title: "QUOTATION",
    number: q.number,
    date: day(ymd(q.date)),
    status: q.status,
    hideStatus: HIDE_STATUS_ON_PRINT.has("quote"),
    watermark: watermarkForStatus(q.status),
    company: letter.company,
    party: {
      label: "Customer",
      name: q.customer.name,
      tin: q.customer.tin,
      billingAddress,
      deliveryAddress,
      contactPerson: q.contact?.name ?? null,
      phone: q.contact?.phone ?? null,
      email: q.contact?.email ?? null,
    },
    meta: [
      { label: "Valid until", value: day(ymd(q.validUntil)) },
      ...(buyerPoNo ? [{ label: "Customer PO / RFQ no.", value: buyerPoNo }] : []),
    ],
    // Full-width above items — not in the narrow right meta column.
    subject: q.subject?.trim() ? q.subject : null,
    items: q.items.map((i) => {
      const { description, detail } = splitDescription(i.description);
      return itemRow({
        description,
        detail,
        qty: money(i.qty),
        unit: i.unit,
        unitPrice: money(i.unitPrice),
        amount: money(i.total),
        components: lotComponentParts(i.isLot, i.components),
      });
    }),
    unitPriceLabel: "Unit price",
    totals: customerMoneyTotals({
      contractPrice: total,
      withholdingTotal: money(q.withholdingTotal),
      netReceived: money(q.netReceived),
      withholding,
    }),
    totalInWords: amountInWords(total),
    terms: printedTermsLabel(q.terms) ?? (defaultQuoteTermsText(letter) || null),
    // Modular terms (lawyer/CPA sign-off 2026-11-06): point 2 follows the
    // quote's payment terms, point 3 the per-quote lead time, point 5 the
    // goods/services variant, point 6 only for business customers. A quote
    // with lines that are all services has no physical delivery (no point 4).
    termsBlock: buildQuoteSoTermsPoints(
      {
        validityDays,
        paymentTerms: q.terms,
        deliveryFeeAmount: deliveryFeeLineTotal(
          q.items.map((i) => ({ description: i.description, total: money(i.total) })),
        ),
        leadTimeDays: q.leadTimeDays,
        isServicesOnly: q.items.length > 0 && q.items.every((i) => i.kind === "SERVICES"),
        isIndividual: q.customer.isIndividual,
      },
      letter.wording,
    ),
    termsHeading: letter.wording.termsHeading,
    versionLine: letter.identity.policyVersionLine,
    validity: day(ymd(q.validUntil)),
    // Customer notes only — Quote.internalNotes must never be passed here.
    notes: sanitizePrintedNotes(q.notes),
    // S-69: a quote's own delivery/warranty notes win; otherwise the
    // Settings print defaults (the editor shows the same fallback).
    deliveryNotes: q.deliveryNotes?.trim() ? q.deliveryNotes : letter.print.deliveryNotes || null,
    warrantyNotes: q.warrantyNotes?.trim() ? q.warrantyNotes : letter.print.warrantyNotes || null,
    signatories: quoteSignatories(preparer),
    // S-70: only an approved quote may claim approval on the print.
    generatedNote: q.approvalStatus === "APPROVED" ? "System-generated and approved. No signature required." : null,
    ...footer,
    thankYou: true,
  };
  return { doc, missing: letter.missing };
}

export async function getSalesOrderPrintModel(id: string): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  const so = await db.salesOrder.findUnique({
    where: { id },
    include: {
      items: {
        where: { removedAt: null },
        orderBy: { sortOrder: "asc" },
        include: { components: lotComponentsInclude },
      },
      customer: true,
      contact: { select: { name: true, email: true, phone: true } },
      quote: { select: { number: true, terms: true, leadTimeDays: true, date: true, validUntil: true, buyerPoNo: true } },
      createdBy: { select: { name: true } },
    },
  });
  if (!so) return null;
  const letter = await letterhead(so.settingsVersionId);
  const total = money(so.contractPrice);
  const withholding = snapshotList(so.withholding);
  const footer = await baseFooter("sales_order", letter, { thankYou: true, includePayment: true, qr: true });
  const quoteRfqNo = so.quote?.buyerPoNo?.trim() || null;
  const meta = [
    ...(so.buyerPoNo ? [{ label: "Customer PO/ref", value: so.buyerPoNo }] : []),
    ...(quoteRfqNo && quoteRfqNo !== so.buyerPoNo ? [{ label: "RFQ no.", value: quoteRfqNo }] : []),
    ...(so.buyerPoDate ? [{ label: "Customer PO date", value: day(ymd(so.buyerPoDate)) }] : []),
    ...(so.quote ? [{ label: "Quote no.", value: so.quote.number }] : []),
  ];
  const doc: ProfessionalPrintModel = {
    kind: "sales_order",
    title: "SALES ORDER",
    number: so.number,
    date: day(ymd(so.date)),
    status: so.status,
    hideStatus: HIDE_STATUS_ON_PRINT.has("sales_order"),
    watermark: watermarkForStatus(so.status),
    company: letter.company,
    party: {
      label: "Customer",
      name: so.customer.name,
      tin: so.customer.tin,
      billingAddress: await customerBlockAddress(so.customer),
      deliveryAddress: so.deliveryAddress,
      contactPerson: so.contact?.name ?? null,
      phone: so.contact?.phone ?? null,
      email: so.contact?.email ?? null,
    },
    meta,
    items: so.items.map((i) => {
      const { description, detail } = splitDescription(i.description);
      return itemRow({
        description,
        detail,
        qty: money(i.qty),
        unit: i.unit,
        unitPrice: money(i.unitPrice),
        amount: money(i.total),
        components: lotComponentParts(i.isLot, i.components),
      });
    }),
    totals: customerMoneyTotals({
      contractPrice: total,
      withholdingTotal: money(so.withholdingTotal),
      netReceived: money(so.netReceived),
      withholding,
    }),
    totalInWords: amountInWords(total),
    terms: printedTermsLabel(so.terms),
    // Modular terms, same as the quote: the SO carries the source quote's
    // validity, lead time and payment terms (terms is copied at conversion).
    termsBlock: buildQuoteSoTermsPoints(
      {
        documentType: "sales_order",
        validityDays: so.quote ? validityDaysFromDates(so.quote.date, so.quote.validUntil) : null,
        paymentTerms: so.terms,
        deliveryFeeAmount: deliveryFeeLineTotal(
          so.items.map((i) => ({ description: i.description, total: money(i.total) })),
        ),
        leadTimeDays: so.quote?.leadTimeDays ?? null,
        isServicesOnly: so.items.length > 0 && so.items.every((i) => i.kind === "SERVICES"),
        isIndividual: so.customer.isIndividual,
      },
      letter.wording,
    ),
    termsHeading: letter.wording.termsHeading,
    versionLine: letter.identity.policyVersionLine,
    notes: sanitizePrintedNotes(so.notes),
    deliveryNotes: letter.print.deliveryNotes || null,
    warrantyNotes: letter.print.warrantyNotes || null,
    signatories: customerSignatories(so.createdBy.name),
    ...footer,
    thankYou: true,
  };
  return { doc, missing: letter.missing };
}

// ---------------------------------------------------------------------------
// Billing / Collection
// ---------------------------------------------------------------------------

export async function getBillingPrintModel(id: string): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  const b = await db.billing.findUnique({
    where: { id },
    include: {
      customer: true,
      salesOrder: {
        select: {
          number: true,
          terms: true,
          buyerPoNo: true,
          quote: { select: { number: true, buyerPoNo: true } },
          deliveries: {
            where: { voidedAt: null },
            orderBy: [{ deliveryDate: "asc" }, { createdAt: "asc" }],
            select: { drNumber: true },
          },
        },
      },
      createdBy: { select: { name: true } },
    },
  });
  if (!b) return null;
  const letter = await letterhead();
  const amount = money(b.amount);
  // Customer copy: Total (gross) only — never show EWT / net expected.
  // (No Subtotal row: it printed the same amount as the Total.)
  // withholdingExpected / netExpected stay on the billing record for office use.
  const totals: PrintMoneyLine[] = [{ label: "Total", amount, emphasize: true }];
  const footer = await baseFooter("billing", letter, { thankYou: true, includePayment: true });
  const billingAddress = await customerBlockAddress(b.customer);
  const deliveryAddress = await suggestedDeliveryAddress(b.customer);
  const termsLabel = humanPaymentTermsLabel(b.salesOrder.terms);
  const doc: ProfessionalPrintModel = {
    kind: "billing",
    title: "BILLING STATEMENT",
    // Standardized invoice-number presentation (Jerwin 2026-11-21): the
    // Sales Invoice (booklet) number is the document's primary number —
    // it headlines the print and the component labels it "Sales Invoice
    // no." — while the internal billing number rides secondary in the
    // meta strip as "Billing no.". Same scheme as the packing list and
    // the collection acknowledgement.
    number: formatBookletNumber(b.invoiceNo),
    date: day(ymd(b.invoiceDate)),
    status: b.status,
    hideStatus: HIDE_STATUS_ON_PRINT.has("billing"),
    watermark: watermarkForStatus(b.status),
    company: letter.company,
    party: {
      label: "Customer",
      name: b.customer.name,
      tin: b.customer.tin,
      billingAddress,
      deliveryAddress,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      { label: "Billing no.", value: b.number },
      { label: "Due date", value: day(ymd(b.dueDate)) },
      { label: "Sales order", value: b.salesOrder.number },
      ...(b.salesOrder.quote ? [{ label: "Quote no.", value: b.salesOrder.quote.number }] : []),
      ...(b.salesOrder.deliveries.length
        ? [{ label: "DR no.", value: b.salesOrder.deliveries.map((d) => formatSerialDisplay(d.drNumber) ?? d.drNumber).join(", ") }]
        : []),
      ...(b.salesOrder.buyerPoNo ? [{ label: "Customer PO/ref", value: b.salesOrder.buyerPoNo }] : []),
      ...(b.salesOrder.quote?.buyerPoNo?.trim() &&
      b.salesOrder.quote.buyerPoNo.trim() !== b.salesOrder.buyerPoNo
        ? [{ label: "RFQ no.", value: b.salesOrder.quote.buyerPoNo.trim() }]
        : []),
      ...(termsLabel ? [{ label: "Terms", value: termsLabel }] : []),
    ],
    items: [
      // Finding 180: this row is the amount billed on this statement, not
      // a line item — a billing can cover part of an order, so printing
      // the order's real lines would misstate it. The row says so in its
      // detail line and carries no fabricated quantity or unit.
      itemRow({
        description: `Billing for sales order ${b.salesOrder.number} (Sales Invoice No. ${formatBookletNumber(b.invoiceNo)})`,
        detail: "Amount billed on this statement — not a separate line item.",
        qty: "",
        unit: "",
        unitPrice: amount,
        amount,
      }),
    ],
    totals,
    // Words must equal the Total shown (gross), to the centavo.
    totalInWords: amountInWords(amount),
    terms: printedTermsLabel(b.salesOrder.terms),
    // Item 14: the payment-schedule table under the terms — rows only
    // for the COD / 50-50 / Net 30 kinds, null (no table, print
    // byte-identical) for every other terms value.
    paymentSchedule: buildPaymentSchedule({
      paymentTerms: b.salesOrder.terms,
      total: amount,
      invoiceDateYmd: ymd(b.invoiceDate),
    }),
    notes: sanitizePrintedNotes(b.notes),
    signatories: customerSignatories(b.createdBy.name),
    ...footer,
    thankYou: true,
  };
  return { doc, missing: letter.missing };
}

export async function getCollectionPrintModel(id: string): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  const c = await db.collection.findUnique({
    where: { id },
    include: {
      customer: true,
      allocations: {
        include: {
          billing: {
            select: {
              number: true,
              invoiceNo: true,
              salesOrder: { select: { number: true, buyerPoNo: true } },
            },
          },
        },
      },
      createdBy: { select: { name: true } },
    },
  });
  if (!c) return null;
  const letter = await letterhead();
  const received = money(c.amountReceived);
  const whTotal = money(
    c.allocations.reduce((a, x) => a + Number(money(x.withholdingApplied)), 0).toFixed(2),
  );
  const totals: PrintMoneyLine[] = [{ label: "Amount received", amount: received, emphasize: true }];
  if (Number(whTotal) > 0) totals.unshift({ label: "EWT (2307) applied", amount: whTotal });
  const footer = await baseFooter("collection", letter, { thankYou: true });
  // Billing numbers already carry their "BL-" prefix — do not add another.
  // The booklet number rides under its standardized name (Sales Invoice
  // No.), the same wording as the billing print and the packing list.
  const refs = c.allocations.map((a) => `${a.billing.number} / Sales Invoice No. ${formatBookletNumber(a.billing.invoiceNo)}`);
  // The customer's own filing chain: the order and their PO reference,
  // the same references the billing print carries.
  const soRefs = [...new Set(c.allocations.map((a) => a.billing.salesOrder.number))];
  const poRefs = [
    ...new Set(c.allocations.map((a) => a.billing.salesOrder.buyerPoNo).filter((v): v is string => Boolean(v))),
  ];
  const doc: ProfessionalPrintModel = {
    kind: "collection",
    title: "Collection Acknowledgement",
    number: c.number,
    date: day(ymd(c.date)),
    status: c.status,
    watermark: watermarkForStatus(c.status),
    company: letter.company,
    party: {
      label: "Customer",
      name: c.customer.name,
      tin: c.customer.tin,
      billingAddress: await customerBlockAddress(c.customer),
      deliveryAddress: null,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      { label: "Method", value: COLLECTION_METHOD_LABELS[c.method as keyof typeof COLLECTION_METHOD_LABELS] ?? c.method },
      ...(c.receiptNo ? [{ label: "Receipt no.", value: c.receiptNo }] : []),
      ...(c.reference ? [{ label: "Reference", value: c.reference }] : []),
      ...(refs.length ? [{ label: "Applied to", value: refs.join(", ")}] : []),
      ...(soRefs.length ? [{ label: "Sales order", value: soRefs.join(", ") }] : []),
      ...(poRefs.length ? [{ label: "Customer PO/ref", value: poRefs.join(", ") }] : []),
    ],
    items: [
      itemRow({
        description: `Collection acknowledgement${c.receiptNo ? ` · OR/AR ${c.receiptNo}` : ""}`,
        qty: "1.00",
        unit: "lot",
        unitPrice: received,
        amount: received,
      }),
    ],
    totals,
    totalInWords: amountInWords(received),
    notes: c.notes,
    ewtNote: Number(whTotal) > 0 ? letter.wording.ewt2307Note : null,
    signatories: [
      { role: "Prepared by", name: c.createdBy.name },
      { role: "Received by", name: null },
    ],
    ...footer,
    thankYou: true,
  };
  return { doc, missing: letter.missing };
}

// ---------------------------------------------------------------------------
// Supplier PO / Receiving report
// ---------------------------------------------------------------------------

export async function getPurchaseOrderPrintModel(
  id: string,
  viewer: PermissionUser,
): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  assertCosts(viewer);
  const po = await db.purchaseOrder.findUnique({
    where: { id },
    include: {
      supplier: true,
      supplierContact: { select: { name: true, email: true, phone: true } },
      salesOrder: { select: { number: true } },
      items: { where: { removedAt: null }, orderBy: { sortOrder: "asc" } },
      createdBy: { select: { name: true } },
    },
  });
  if (!po) return null;
  const letter = await letterhead();
  const total = money(po.subtotal);
  const footer = await baseFooter("supplier_po", letter, { qr: true });
  const doc: ProfessionalPrintModel = {
    kind: "supplier_po",
    title: "Purchase order",
    number: po.revision > 1 ? `${po.number} (rev. ${po.revision})` : po.number,
    date: day(ymd(po.date)),
    status: po.status,
    watermark: watermarkForStatus(po.status),
    company: letter.company,
    party: {
      label: "Supplier",
      name: po.supplier.name,
      tin: po.supplier.tin,
      billingAddress: po.supplierAddressText,
      deliveryAddress: po.deliveryAddressText,
      contactPerson: po.supplierContact?.name ?? null,
      phone: po.supplierContact?.phone ?? null,
      email: po.supplierContact?.email ?? null,
    },
    meta: [
      ...(po.expectedDate ? [{ label: "Expected delivery", value: day(ymd(po.expectedDate)) }] : []),
      ...(po.salesOrder ? [{ label: "Our SO ref.", value: po.salesOrder.number }] : []),
      ...(po.terms ? [{ label: "Terms", value: po.terms }] : []),
    ],
    items: po.items.map((i) =>
      itemRow({
        description: i.description,
        qty: money(i.qty),
        unit: i.unit,
        unitPrice: money(i.unitCost),
        amount: money(i.total),
      }),
    ),
    unitPriceLabel: "Unit cost",
    totals: moneyTotals(total),
    totalInWords: amountInWords(total),
    terms: po.terms,
    notes: po.notes,
    deliveryNotes: letter.print.deliveryNotes || null,
    signatories: [
      { role: "Prepared by", name: po.createdBy.name, date: formatDateTime(po.createdAt) },
      // No "Approved by" block: who approved a PO, and when, is internal
      // only and never prints (owner decision 2026-11-09, same as quotes).
      { role: "Received by", name: null },
    ],
    ...footer,
  };
  return { doc, missing: letter.missing };
}

export async function getReceivingReportPrintModel(
  id: string,
  viewer: PermissionUser,
): Promise<{ doc: ProfessionalPrintModel; missing: string[]; purchaseOrderId: string } | null> {
  const rr = await db.receivingReport.findUnique({
    where: { id },
    include: {
      purchaseOrder: {
        include: {
          supplier: true,
          salesOrder: { select: { number: true } },
          items: { where: { removedAt: null }, select: { id: true, description: true, unit: true, unitCost: true } },
        },
      },
      items: true,
      receivedBy: { select: { name: true } },
      createdBy: { select: { name: true } },
    },
  });
  if (!rr) return null;
  const letter = await letterhead();
  // Costs only when the print setting is ON *and* the viewer may see costs.
  const showCosts = !!letter.print.showReceivingReportCosts && canSeeCosts(viewer);
  const byId = new Map(rr.purchaseOrder.items.map((i) => [i.id, i]));
  const items = rr.items.map((x) => {
    const poItem = byId.get(x.purchaseOrderItemId);
    const qty = money(x.qtyReceived);
    const unitCost = showCosts && poItem ? money(poItem.unitCost) : "0.00";
    const amount = showCosts ? (Number(qty) * Number(unitCost)).toFixed(2) : "0.00";
    return itemRow({
      description: poItem?.description ?? "(removed line)",
      qty,
      unit: poItem?.unit ?? "pc",
      unitPrice: unitCost,
      amount,
    });
  });
  const subtotal = items.reduce((a, i) => a + Number(i.amount), 0).toFixed(2);
  const footer = await baseFooter("receiving_report", letter, {});
  const doc: ProfessionalPrintModel = {
    kind: "receiving_report",
    title: "Receiving Report",
    number: rr.number,
    date: day(ymd(rr.receivedDate)),
    status: rr.status,
    watermark: watermarkForStatus(rr.status),
    company: letter.company,
    party: {
      label: "Supplier",
      name: rr.purchaseOrder.supplier.name,
      tin: rr.purchaseOrder.supplier.tin,
      billingAddress: null,
      deliveryAddress: rr.purchaseOrder.deliveryAddressText,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      { label: "PO no.", value: rr.purchaseOrder.number },
      ...(rr.purchaseOrder.salesOrder ? [{ label: "Our SO ref.", value: rr.purchaseOrder.salesOrder.number }] : []),
      ...(rr.deliveryRef ? [{ label: "Delivery ref.", value: rr.deliveryRef }] : []),
      { label: "Received by", value: rr.receivedBy.name },
    ],
    items,
    hideLineAmounts: !showCosts,
    unitPriceLabel: showCosts ? "Unit cost" : undefined,
    totals: showCosts ? moneyTotals(subtotal) : undefined,
    totalInWords: showCosts ? amountInWords(subtotal) : undefined,
    notes: rr.notes,
    signatories: [
      { role: "Prepared by", name: rr.createdBy.name },
      { role: "Received by", name: rr.receivedBy.name },
      { role: "Approved by", name: null },
    ],
    ...footer,
  };
  return { doc, missing: letter.missing, purchaseOrderId: rr.purchaseOrderId };
}

// ---------------------------------------------------------------------------
// Supplier payment / Expense
// ---------------------------------------------------------------------------

export async function getSupplierPaymentPrintModel(
  id: string,
  viewer: PermissionUser,
): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  assertCosts(viewer);
  const p = await db.supplierPayment.findUnique({
    where: { id },
    include: {
      supplier: true,
      cashAccount: { select: { name: true } },
      allocations: {
        include: { supplierBill: { select: { billNumber: true } } },
      },
      withholdings: true,
      createdBy: { select: { name: true } },
    },
  });
  if (!p) return null;
  const letter = await letterhead();
  const paid = money(p.amountPaid);
  const ewt = p.allocations.reduce((a, x) => a + Number(money(x.withholdingApplied)), 0);
  const ewtStr = ewt.toFixed(2);
  const totals: PrintMoneyLine[] = [{ label: "Amount paid", amount: paid }];
  if (ewt > 0) {
    totals.push({ label: "EWT withheld", amount: ewtStr });
    totals.push({ label: "Total applied (cash + EWT)", amount: (Number(paid) + ewt).toFixed(2), emphasize: true });
  } else {
    totals[0] = { label: "Total", amount: paid, emphasize: true };
  }
  const footer = await baseFooter("supplier_payment", letter, {});
  const billRefs = p.allocations.map((a) => `Bill ${a.supplierBill.billNumber}`);
  const doc: ProfessionalPrintModel = {
    kind: "supplier_payment",
    title: "Supplier Payment Voucher",
    number: p.number,
    date: day(ymd(p.date)),
    status: p.status,
    watermark: watermarkForStatus(p.status),
    company: letter.company,
    party: {
      label: "Supplier",
      name: p.supplier.name,
      tin: p.supplier.tin,
      billingAddress: null,
      deliveryAddress: null,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      { label: "Method", value: PAYMENT_METHOD_LABELS[p.method as keyof typeof PAYMENT_METHOD_LABELS] ?? p.method },
      ...(p.reference ? [{ label: "Reference", value: p.reference }] : []),
      ...(p.cashAccount ? [{ label: "Paid from", value: p.cashAccount.name }] : []),
      ...(billRefs.length ? [{ label: "Bills", value: billRefs.join(", ") }] : []),
    ],
    items: p.allocations.map((a) =>
      itemRow({
        description: `Payment for bill ${a.supplierBill.billNumber}`,
        qty: "1.00",
        unit: "lot",
        unitPrice: money(a.cashApplied),
        amount: money(a.cashApplied),
      }),
    ),
    totals,
    totalInWords: amountInWords(paid),
    notes: p.notes,
    ewtNote: ewt > 0 ? letter.wording.ewt2307Note : null,
    signatories: [
      { role: "Prepared by", name: p.createdBy.name },
      { role: "Approved by", name: null },
      { role: "Received by", name: null },
    ],
    ...footer,
  };
  return { doc, missing: letter.missing };
}

export async function getExpensePrintModel(
  id: string,
  viewer: PermissionUser,
): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  assertCosts(viewer);
  const e = await db.expense.findUnique({
    where: { id },
    include: {
      supplier: true,
      category: true,
      cashAccount: { select: { name: true } },
      salesOrder: { select: { number: true } },
      createdBy: { select: { name: true } },
    },
  });
  if (!e) return null;
  const letter = await letterhead();
  const amount = money(e.amount);
  const wh = money(e.withholdingApplied);
  const totals: PrintMoneyLine[] = [{ label: "Amount", amount }];
  if (Number(wh) > 0) {
    totals.push({ label: "EWT withheld", amount: wh });
    totals.push({ label: "Net cash out", amount: (Number(amount) - Number(wh)).toFixed(2), emphasize: true });
  } else {
    totals[0] = { label: "Total", amount, emphasize: true };
  }
  const payeeName = e.supplier?.name ?? e.payeeText ?? "—";
  const footer = await baseFooter("expense", letter, {});
  const doc: ProfessionalPrintModel = {
    kind: "expense",
    title: "Expense Voucher",
    number: e.number,
    date: day(ymd(e.date)),
    status: e.status,
    watermark: watermarkForStatus(e.status),
    company: letter.company,
    party: {
      label: "Payee",
      name: payeeName,
      tin: e.supplier?.tin ?? null,
      billingAddress: null,
      deliveryAddress: null,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      { label: "Category", value: e.category.label },
      ...(e.cashAccount ? [{ label: "Paid from", value: e.cashAccount.name }] : []),
      ...(e.salesOrder ? [{ label: "Sales order", value: e.salesOrder.number }] : []),
      ...(e.receiptNo ? [{ label: "Receipt no.", value: e.receiptNo }] : []),
    ],
    items: [
      itemRow({
        description: e.notes?.trim() || e.category.label,
        qty: "1.00",
        unit: "lot",
        unitPrice: amount,
        amount,
      }),
    ],
    totals,
    totalInWords: amountInWords(amount),
    notes: e.notes,
    ewtNote: Number(wh) > 0 ? letter.wording.ewt2307Note : null,
    signatories: [
      { role: "Prepared by", name: e.createdBy.name },
      { role: "Approved by", name: null },
      { role: "Received by", name: null },
    ],
    ...footer,
  };
  return { doc, missing: letter.missing };
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

/**
 * S-54: a collection's withholding (2307) prints on its own ledger line.
 * Cash (+ unapplied credit) stays on the Collection line; the 2307 line that
 * follows it carries only the withheld amount. Running balances still end at
 * the same closing balance — the cash line's balance is the final balance
 * plus the withholding back.
 */
export type StatementLedgerInput = NonNullable<Awaited<ReturnType<typeof getStatement>>>["lines"][number];

export function statementLedgerLines(lines: readonly StatementLedgerInput[]) {
  const out: { date: string; description: string; charges: string | null; credits: string | null; balance: string }[] = [];
  for (const line of lines) {
    if (line.kind === "billing") {
      out.push({
        date: day(line.date),
        description: `Booklet invoice #${formatBookletNumber(line.invoiceNo)} · due ${day(line.dueDate)}`,
        charges: line.amount,
        credits: null,
        balance: line.runningBalance,
      });
      continue;
    }
    // Audit D: a credit memo is its own line (no method, no withholding).
    if (line.kind === "credit") {
      out.push({
        date: day(line.date),
        description: `Credit memo ${line.number} · goods returned`,
        charges: null,
        credits: line.amount,
        balance: line.runningBalance,
      });
      continue;
    }
    // A settlement-only share is its own line: it reduced the balance
    // without cash, so it never rides on the Collection line's credits.
    // It names its collection the way the Collection line does — the
    // receipt number when one was written, else the collection number.
    if (line.kind === "settlement") {
      out.push({
        date: day(line.date),
        description: `Settled without cash · ${line.receiptNo ?? line.number}`,
        charges: null,
        credits: line.amount,
        balance: line.runningBalance,
      });
      continue;
    }
    const method = COLLECTION_METHOD_LABELS[line.method as keyof typeof COLLECTION_METHOD_LABELS] ?? line.method;
    // Audit E: a deposit collection is labelled as a deposit.
    const label = `${line.isDeposit ? "Deposit" : "Collection"} · ${method}${line.receiptNo ? ` · ${line.receiptNo}` : ""}`;
    const cashAndUnapplied = fromScaled(toScaled(line.cash, 2) + toScaled(line.unapplied, 2), 2);
    const wh = line.withholding;
    if (Number(wh) > 0) {
      if (Number(cashAndUnapplied) > 0) {
        out.push({
          date: day(line.date),
          description: label,
          charges: null,
          credits: cashAndUnapplied,
          balance: fromScaled(toScaled(line.runningBalance, 2) + toScaled(wh, 2), 2),
        });
      }
      out.push({
        date: day(line.date),
        description: `Less: EWT withheld (BIR Form 2307) · ${method}${line.receiptNo ? ` · ${line.receiptNo}` : ""}`,
        charges: null,
        credits: wh,
        balance: line.runningBalance,
      });
    } else {
      out.push({
        date: day(line.date),
        description: label,
        charges: null,
        credits: cashAndUnapplied,
        balance: line.runningBalance,
      });
    }
  }
  return out;
}


export async function getCustomerStatementPrintModel(
  customerId: string,
  from?: Date | null,
  to?: Date | null,
): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  const stmt = await getStatement(customerId, from, to);
  if (!stmt) return null;
  const letter = await letterhead();
  const footer = await baseFooter("customer_statement", letter, { thankYou: true, includePayment: true });
  const aging = AGING_BUCKETS.map((b) => ({ label: AGING_BUCKET_LABELS[b], amount: stmt.aging[b] }));
  const doc: ProfessionalPrintModel = {
    kind: "customer_statement",
    title: "Statement of Account",
    number: stmt.customer.name,
    date: manilaDay(),
    status: "OPEN",
    watermark: null,
    company: letter.company,
    party: {
      label: "Customer",
      name: stmt.customer.name,
      tin: stmt.customer.tin,
      billingAddress: stmt.customer.address,
      deliveryAddress: null,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      ...(stmt.from || stmt.to
        ? [{ label: "Period", value: `${day(stmt.from)} – ${day(stmt.to)}` }]
        : []),
    ],
    ledger: {
      openingBalance: stmt.openingBalance,
      closingBalance: stmt.closingBalance,
      aging,
      lines: statementLedgerLines(stmt.lines),
    },
    totalInWords: statementWords(stmt.closingBalance),
    signatories: [
      { role: "Prepared by", name: null },
      { role: "Approved by", name: null },
    ],
    ...footer,
    thankYou: true,
  };
  return { doc, missing: letter.missing };
}

export async function getSupplierStatementPrintModel(
  supplierId: string,
  viewer: PermissionUser,
  from?: Date | null,
  to?: Date | null,
): Promise<{ doc: ProfessionalPrintModel; missing: string[] } | null> {
  assertCosts(viewer);
  const supplier = await db.supplier.findUnique({
    where: { id: supplierId },
    include: {
      addresses: { where: { archivedAt: null, kind: "BILLING" }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }], take: 1 },
    },
  });
  if (!supplier) return null;
  const letter = await letterhead();
  // Date filter (2026-11-07, owner-approved): same from/to convention as the
  // customer statement — no dates means all-time, as before.
  const bills = await db.supplierBill.findMany({
    where: {
      supplierId,
      status: { not: "VOID" },
      ...(from || to
        ? { billDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
    },
    include: { allocations: { where: { supplierPayment: { status: "POSTED" } } } },
    orderBy: [{ billDate: "asc" }, { createdAt: "asc" }],
  });
  const payments = await db.supplierPayment.findMany({
    where: {
      supplierId,
      status: "POSTED",
      ...(from || to
        ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
    },
    include: { allocations: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });

  // Opening balance: bills before `from` minus payments before `from`, so a
  // filtered statement still starts from what was really owed.
  let opening = 0;
  if (from) {
    const priorBills = await db.supplierBill.findMany({
      where: { supplierId, status: { not: "VOID" }, billDate: { lt: from } },
      select: { amount: true },
    });
    for (const b of priorBills) opening += Number(money(b.amount));
    const priorPayments = await db.supplierPayment.findMany({
      where: { supplierId, status: "POSTED", date: { lt: from } },
      include: { allocations: true },
    });
    for (const p of priorPayments) {
      opening -= p.allocations.reduce((a, x) => a + Number(money(x.cashApplied)) + Number(money(x.withholdingApplied)), 0);
    }
  }

  type Line =
    | { kind: "bill"; date: string; label: string; amount: string; id: string }
    | { kind: "payment"; date: string; label: string; cash: string; ewt: string; id: string };

  const lines: Line[] = [];
  for (const b of bills) {
    lines.push({
      kind: "bill",
      date: ymd(b.billDate)!,
      label: `Bill ${b.billNumber}`,
      amount: money(b.amount),
      id: b.id,
    });
  }
  for (const p of payments) {
    const cash = p.allocations.reduce((a, x) => a + Number(money(x.cashApplied)), 0).toFixed(2);
    const ewt = p.allocations.reduce((a, x) => a + Number(money(x.withholdingApplied)), 0).toFixed(2);
    lines.push({
      kind: "payment",
      date: ymd(p.date)!,
      label: `Payment ${p.number}`,
      cash,
      ewt,
      id: p.id,
    });
  }
  lines.sort((a, b) => a.date.localeCompare(b.date));

  let running = opening;
  const ledgerLines = lines.map((line) => {
    if (line.kind === "bill") running += Number(line.amount);
    else running -= Number(line.cash) + Number(line.ewt);
    return {
      date: day(line.date),
      description: line.label,
      charges: line.kind === "bill" ? line.amount : null,
      credits: line.kind === "payment" ? (Number(line.cash) + Number(line.ewt)).toFixed(2) : null,
      balance: running.toFixed(2),
    };
  });

  const address = supplier.addresses[0] ? formatAddress(supplier.addresses[0]) : supplier.address;
  const footer = await baseFooter("supplier_statement", letter, {});
  const closing = running.toFixed(2);
  const doc: ProfessionalPrintModel = {
    kind: "supplier_statement",
    title: "Supplier Statement of Account",
    number: supplier.name,
    date: manilaDay(),
    status: "OPEN",
    watermark: null,
    company: letter.company,
    party: {
      label: "Supplier",
      name: supplier.name,
      tin: supplier.tin,
      billingAddress: address,
      deliveryAddress: null,
      contactPerson: null,
      phone: null,
      email: null,
    },
    meta: [
      ...(from || to
        ? [{ label: "Period", value: `${day(from ? ymd(from) : null)} – ${day(to ? ymd(to) : null)}` }]
        : []),
    ],
    ledger: {
      openingBalance: opening.toFixed(2),
      closingBalance: closing,
      lines: ledgerLines,
    },
    totalInWords: statementWords(closing),
    signatories: [
      { role: "Prepared by", name: null },
      { role: "Approved by", name: null },
    ],
    ...footer,
  };
  return { doc, missing: letter.missing };
}

/** Re-export thank-you constant for tests that assert customer copy. */
export { THANK_YOU };
