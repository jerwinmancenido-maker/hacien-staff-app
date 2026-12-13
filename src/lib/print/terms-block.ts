// Modular 7-point terms block for Quote and SO prints.
// Document voice (finding 1356, task 5.6): the block is shared, but the
// document-sensitive wording renders per document type — on a sales order
// the terms speak of the sales order, never of a quotation. Only Points 1
// and 5 carry document-sensitive wording (census in the task 5.6 PR);
// Points 2, 3, 4, 6 and 7 are document-neutral and render identically on
// both documents, and the quote variant is byte-unchanged.
// Source: /workspace/hacien/legal/quote-so-terms-block-v3.md (Terms of Sale v3),
// as approved by the lawyer & CPA (sign-off pasted 2026-11-06): the block
// stays printed (QR-only was rejected) but follows the quote — point 2
// prints only the payment sentence matching the quote's terms, point 3
// takes the per-quote lead time, point 5 has goods (5A) and services-only
// (5B) variants, point 6 prints for business/government customers only,
// point 7 stays on every quote with "past their due date".
//
// Numbering: points keep their lawyer's numbers (1–7) even when one is
// omitted, so the printed numbers always match the Terms of Sale clauses.
//
// COD + custom terms (OpenBot lawyer ruling 2026-11-23; Jerwin approved the
// lawyer's recommendations the same day): "COD" is a first-class structured
// term — Point 2 prints the dedicated COD text (Option 1A) and the 50%
// down-payment sentence is fully suppressed; custom terms print the quote's
// own text plus the Option 3A anti-fraud sentence; the printed Remarks row
// is generated from the same structured term and free-text notes are
// stripped of unlinked payment-term words, so the two can never contradict.
// The printed Terms of Sale was locked as v3.1 on 2026-12-06, on the
// retained lawyer's confirmation of the v3.1 text (approved as-is; the
// Point 2 wording itself did not change in the bump).

import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import type { Settings } from "@/lib/settings/schema";

/**
 * The version of the Terms of Sale this block prints — sourced from
 * quote-so-terms-block-v3.md (Terms of Sale v3, lawyer & CPA sign-off
 * 2026-11-06). The footer policy version line names this version
 * (POLICY_VERSION_LINE is composed from it, and the settings seed
 * default is pinned equal by tests), so the block and the line cannot
 * drift apart silently again (finding 1644). The block's Point 2 has
 * printed the v3.1 wording since 2026-11-23; the version line was
 * locked as v3.1 on 2026-12-06, when the retained lawyer confirmed the
 * v3.1 text as-is.
 */
export const TERMS_OF_SALE_VERSION = "v3.1" as const;

export const TERMS_AND_CONDITIONS_HEADING = "TERMS AND CONDITIONS" as const;

/**
 * The wording fields the terms builders read (Company Profile slice 2,
 * census F4). Print callers pass the document snapshot's
 * settings.wording; the fallback is assembled from this module's own
 * constants, which the settings seed copies verbatim (pinned by tests),
 * so snapshot-less callers render exactly what they did before.
 */
export type TermsWording = Pick<
  Settings["wording"],
  | "termsHeading"
  | "termsPoint1ValidityDefault"
  | "termsPoint1ValidityCustom"
  | "termsPoint1Body"
  | "termsPoint2Upfront"
  | "termsPoint2FiftyFifty"
  | "termsPoint2Net30"
  | "termsPoint2Cod"
  | "termsPaymentAntiFraud"
  | "termsCustomTermsAntiFraud"
  | "termsPoint3WithLeadTime"
  | "termsPoint3NoLeadTime"
  | "termsPoint4"
  | "termsPoint5Goods"
  | "termsPoint5Services"
  | "termsPoint6"
  | "termsPoint7"
>;

/**
 * Which document the shared block is printed on. The quote is the default
 * (every existing caller), and its rendering is byte-unchanged; a sales
 * order gets the same clauses re-voiced by salesOrderVoice below.
 */
export type TermsDocumentType = "quote" | "sales_order";

/**
 * The document-sensitive phrases of the shared block, in sales-order
 * voice. Applied ONLY to Points 1 and 5 — the census of all 7 points
 * (task 5.6) found quote voice nowhere else: Point 2's variants speak of
 * "this document" / "order confirmation" (and a custom term prints the
 * document's own stored text verbatim, per the Option 3A ruling), Point 3
 * speaks of "our order confirmation", and Points 4, 6 and 7 name no
 * document at all. Clause meaning, numbering and variant selection are
 * untouched — only the document the words address changes. A phrase a
 * settings-customised wording no longer contains simply does not match,
 * so the transform can never invent wording.
 */
const SALES_ORDER_VOICE: { quote: string; order: string }[] = [
  { quote: "This quotation", order: "This sales order" },
  { quote: "this quotation", order: "this sales order" },
  { quote: "the quote states otherwise", order: "the order states otherwise" },
  { quote: "revised quotation", order: "revised sales order" },
];

export function salesOrderVoice(text: string): string {
  let out = text;
  for (const { quote, order } of SALES_ORDER_VOICE) {
    out = out.split(quote).join(order);
  }
  return out;
}

/** Re-voice a document-sensitive point for the target document. */
function inDocumentVoice(
  text: string,
  documentType: TermsDocumentType,
): string {
  return documentType === "sales_order" ? salesOrderVoice(text) : text;
}

/**
 * Builds Point 1's validity sentence:
 * - If default (the settings seed's 15 days, or null/undefined): "This quotation is valid for 15 days unless the quote states otherwise."
 * - If custom N days: "This quotation is valid for N days."
 */
export function quoteValiditySentence(
  validityDays?: number | null,
  wording: TermsWording = FALLBACK_TERMS_WORDING,
): string {
  // The default branch is the lawyer's standard-validity sentence. Its
  // comparator is the settings SEED's standard validity
  // (DEFAULT_SETTINGS.quotes.defaultValidityDays, 15 — the collapsed
  // duplicate of this module's old private constant, pinned equal by
  // tests) — NOT a document snapshot's configured value: seed snapshots
  // configure 30 there while every seeded quote/SO also spans 30 days,
  // so keying off the configured value would print the 15-day sentence
  // on quotes whose stated validity is 30 days.
  if (validityDays == null || validityDays === DEFAULT_SETTINGS.quotes.defaultValidityDays) {
    return wording.termsPoint1ValidityDefault;
  }
  return wording.termsPoint1ValidityCustom.replace("{days}", String(validityDays));
}

/**
 * Point 1's delivery-fee sentence (findings 159/212, task 5.9). Census:
 * a quote/SO record carries NO delivery-fee field and NO free/included
 * flag — the only delivery-fee fact a document itself can hold is a
 * delivery-fee LINE (staff-typed, or the "Delivery fee" line a converted
 * store order carries), whose amount is already inside the document
 * total. Everything else is governed by Jerwin's ruled model (2026-11-14,
 * D3): delivery fees are NOT charged on the quote/PO/SO — delivery is
 * sometimes free and sometimes booked at HACIEN's own expense, recorded
 * as an Expense linked to the order. So the sentence is derived:
 * - a delivery-fee line totalling > 0 -> charged, with its amount,
 *   stated as included in this document's total (it is, by construction);
 * - a delivery-fee line totalling exactly 0 -> free, stated as free
 *   (the sentence speaks of the document's NET delivery charge: fee
 *   lines that net to zero, e.g. +500.00 and −500.00, charge the
 *   customer nothing for delivery, so "free" is the true statement);
 * - a delivery-fee line totalling BELOW 0 -> the ruled-model default:
 *   a negative total is a credit, not a fee, and no negative "fee
 *   included" claim is ever printed;
 * - no delivery-fee line at all -> the ruled-model default below: no
 *   delivery fee is charged on this document and any delivery cost is
 *   at our expense. (A fee "included in the prices" with no line cannot
 *   be told apart from no fee at all in the data, so no such statement
 *   is ever printed.)
 * The old line — "The delivery fee is quoted separately." — was false
 * under the ruled model: no separate quote of a delivery fee exists.
 * It survives in every settings version stored before this change (the
 * current latest version and every version pinned on already-issued
 * documents), so the derivation treats it as replaceable exactly like
 * the new default sentence — see TERMS_POINT1_DELIVERY_LEGACY.
 */
export const TERMS_POINT1_DELIVERY_DEFAULT =
  "No delivery fee is charged on this document; any delivery cost is at our expense.";
export const TERMS_POINT1_DELIVERY_FREE =
  "Delivery is free \u2014 no delivery fee is charged on this document.";

/**
 * The pre-fix delivery sentence, still stored verbatim in every settings
 * version created before the findings 159/212 fix (including versions
 * pinned on already-issued quotes/SOs). It is replaceable by the
 * derivation exactly like TERMS_POINT1_DELIVERY_DEFAULT, so stored and
 * pinned wordings derive from the document's facts with no data
 * migration. It lives ONLY here as a recognition key — never in the
 * settings seed or the fallback body.
 */
export const TERMS_POINT1_DELIVERY_LEGACY =
  "The delivery fee is quoted separately.";

export function deliveryFeeSentence(deliveryFeeAmount?: string | null): string {
  if (deliveryFeeAmount == null) return TERMS_POINT1_DELIVERY_DEFAULT;
  const value = Number(String(deliveryFeeAmount).replace(/,/g, ""));
  if (!Number.isFinite(value)) return TERMS_POINT1_DELIVERY_DEFAULT;
  if (value < 0) return TERMS_POINT1_DELIVERY_DEFAULT;
  if (value === 0) return TERMS_POINT1_DELIVERY_FREE;
  return `A delivery fee of \u20b1${deliveryFeeAmount} is included in the total on this document.`;
}

/**
 * A line names a delivery charge when its main description IS one of the
 * recognised charge names, optionally followed by ONE suffix: a
 * parenthetical, or a dash/colon suffix naming the carrier or urgency
 * ("Delivery fee - Lalamove", "Delivery fee – rush",
 * "Delivery fee: Lalamove"). Recognised names: delivery fee(s) /
 * delivery charge(s), shipping fee(s)/charge(s), courier fee(s)/charge(s),
 * freight (bare, fee(s) or charge(s)) and Lalamove fee(s)/charge(s) — each plainly names a
 * delivery charge and nothing else. Deliberately NOT recognised: bare
 * "Shipping"/"Courier" (they can name a service being sold, not a
 * charge), "Handling fee" (a different charge), and any name followed
 * by more words joined with "and" or plain spaces — "Delivery fees
 * and handling" is a bundled services line, not a delivery-fee line.
 */
const DELIVERY_LINE_RE =
  /^(delivery fees?|delivery charges?|shipping (fee|fees|charge|charges)|courier (fee|fees|charge|charges)|freight( (fee|fees|charge|charges))?|lalamove (fee|fees|charge|charges))(\s*\(.*\))?(\s*[-–—:]\s*.+)?$/;

function toHundredths(v: string): bigint | null {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(v).replace(/,/g, "").trim());
  if (!m) return null;
  const h = BigInt(m[2] ?? "0") * 100n + BigInt((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] ? -h : h;
}

function fromHundredths(h: bigint): string {
  const neg = h < 0n; const abs = neg ? -h : h;
  const intPart = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${intPart}.${frac}`;
}

/**
 * The document's own delivery-fee fact: the summed total of its
 * delivery-fee lines (main description — the first line of the item
 * description, as printed — names a delivery charge per
 * DELIVERY_LINE_RE), formatted like print money
 * ("1,500.00"), or null when the document carries no such line.
 */
export function deliveryFeeLineTotal(
  items: { description: string; total: string }[],
): string | null {
  let sum: bigint | null = null;
  for (const item of items) {
    const main = (item.description.split("\n")[0] ?? "").trim().toLowerCase().replace(/[.:]+$/, "");
    if (!DELIVERY_LINE_RE.test(main)) continue;
    const h = toHundredths(item.total);
    if (h == null) continue;
    sum = (sum ?? 0n) + h;
  }
  return sum == null ? null : fromHundredths(sum);
}

/**
 * Point 1 with the validity sentence substituted verbatim per legal specs.
 */
export function quoteSoTermsPoint1(
  validityDays?: number | null,
  wording: TermsWording = FALLBACK_TERMS_WORDING,
  documentType: TermsDocumentType = "quote",
  deliveryFeeAmount?: string | null,
): string {
  const sentence = quoteValiditySentence(validityDays, wording);
  // The delivery-fee sentence is the ONE derived segment of Point 1's
  // body: the default (ruled-model) sentence in the wording is replaced
  // by the sentence the document's own facts support. The LEGACY
  // sentence stored by every pre-fix settings version is replaceable
  // in exactly the same way, so the current settings version and every
  // pinned reprint derive correctly with no data migration. A settings-
  // customised body that contains NEITHER sentence is printed verbatim
  // — the established pattern for customised wording (same as
  // salesOrderVoice): the transform never invents wording in a body an
  // admin rewrote.
  const derived = deliveryFeeSentence(deliveryFeeAmount);
  const stored = wording.termsPoint1Body;
  const body = stored
    .replace(TERMS_POINT1_DELIVERY_DEFAULT, derived)
    .replace(TERMS_POINT1_DELIVERY_LEGACY, derived);
  return inDocumentVoice(`${sentence} ${body}`, documentType);
}

/** The anti-fraud sentence that ends every standard Point 2 variant. */
const PAYMENT_ANTI_FRAUD =
  "Pay by bank transfer, check or cash, only to the account printed on this document.";

/**
 * Option 3A anti-fraud sentence (lawyer ruling 2026-11-23): ends Point 2 on
 * custom-terms quotes — the v3 sentence plus the authorized-representative
 * clause, so the payment-destination safeguard is never dropped.
 */
const CUSTOM_TERMS_ANTI_FRAUD =
  "Pay by bank transfer, check or cash, only to the account printed on this document (or to our authorized representative against an official HACIEN Sales Invoice or Collection Receipt).";

/**
 * COD Point 2 — Option 1A, approved by Jerwin 2026-11-23 on the OpenBot
 * lawyer's recommendation. This constant is the ONLY place the COD wording
 * lives: Point 2 for a COD quote is exactly this text, and the 50%
 * down-payment sentence never prints alongside it. This wording is
 * part of the Terms of Sale locked as v3.1 on 2026-12-06 (retained
 * lawyer's confirmation; the wording itself is unchanged by the lock).
 */
export const COD_POINT2_TEXT =
  "Payment: 100% Cash on Delivery (COD) upon release of goods (checks clear before payment is final). Software and special orders: 100% before we order. Pay by cash or check payable to the name on this document only to our authorized delivery representative (against an official HACIEN Sales Invoice or Collection Receipt), or by bank transfer only to the account printed on this document.";

export type PaymentTermKind =
  | "UPFRONT"
  | "FIFTY_FIFTY"
  | "NET30"
  | "COD"
  | "CUSTOM"
  | "NONE";

export type ResolvedPaymentTerm = {
  kind: PaymentTermKind;
  /** The quote's own payment text (CUSTOM only; null otherwise). */
  customText: string | null;
};

/**
 * Resolve the stored payment-terms string into the ONE structured term that
 * drives both Point 2 and the printed Remarks row, so the two can never
 * disagree. The Settings defaults keep their v3 branches; "COD" (a
 * long-standing saved value on customers and quotes) is a first-class term;
 * any other non-empty string is the quote's own custom terms (Option 3A).
 */
export function resolvePaymentTerm(
  paymentTerms?: string | null,
): ResolvedPaymentTerm {
  const terms = (paymentTerms ?? "").trim();
  if (!terms) return { kind: "NONE", customText: null };
  if (/^cod$/i.test(terms)) return { kind: "COD", customText: null };
  if (terms.startsWith("100% upfront")) return { kind: "UPFRONT", customText: null };
  if (terms.startsWith("50% down")) return { kind: "FIFTY_FIFTY", customText: null };
  if (terms.startsWith("Net 30")) return { kind: "NET30", customText: null };
  return { kind: "CUSTOM", customText: terms };
}

/**
 * Point 2 — payment. Prints ONLY the sentence matching the quote's
 * structured payment term, and never omits Point 2: a COD quote prints the
 * dedicated COD text with the 50% sentence fully suppressed, custom terms
 * print the quote's own text plus the Option 3A anti-fraud sentence, and a
 * quote with no terms recorded prints the anti-fraud sentence alone (no
 * payment schedule is asserted for it).
 */
export function quoteSoTermsPoint2(
  paymentTerms?: string | null,
  wording: TermsWording = FALLBACK_TERMS_WORDING,
): string {
  const term = resolvePaymentTerm(paymentTerms);
  switch (term.kind) {
    case "UPFRONT":
      return `${wording.termsPoint2Upfront} ${wording.termsPaymentAntiFraud}`;
    case "FIFTY_FIFTY":
      return `${wording.termsPoint2FiftyFifty} ${wording.termsPaymentAntiFraud}`;
    case "NET30":
      return `${wording.termsPoint2Net30} ${wording.termsPaymentAntiFraud}`;
    case "COD":
      return wording.termsPoint2Cod;
    case "CUSTOM": {
      const text = (term.customText ?? "").replace(/\.\s*$/, "");
      return `Payment: ${text}. ${wording.termsCustomTermsAntiFraud}`;
    }
    case "NONE":
      return `Payment: ${wording.termsPaymentAntiFraud}`;
  }
}

/**
 * The value printed on the document's "Remarks:" row, generated from the
 * structured term (ruling 2026-11-23): a COD quote's Remarks row is exactly
 * "COD"; every other term keeps its stored string verbatim; no terms
 * recorded returns null so the caller's own fallback applies.
 */
export function printedTermsLabel(paymentTerms?: string | null): string | null {
  if (resolvePaymentTerm(paymentTerms).kind === "COD") return "COD";
  return paymentTerms && paymentTerms.trim() ? paymentTerms : null;
}

/**
 * The payment term in plain words for a document's meta strip (finding
 * 183): a COD term reads "Cash on Delivery (COD)" instead of the bare
 * code. Every other term keeps its stored string verbatim, exactly as
 * printedTermsLabel returns it. This label is for reference rows only —
 * the Remarks row keeps printedTermsLabel (finding 227's decided
 * behaviour, lawyer ruling 2026-11-23, is not reopened).
 */
export function humanPaymentTermsLabel(paymentTerms?: string | null): string | null {
  if (resolvePaymentTerm(paymentTerms).kind === "COD") return "Cash on Delivery (COD)";
  return printedTermsLabel(paymentTerms);
}

/**
 * Payment-term phrases that must never appear in the free-text notes on a
 * printed document (lawyer ruling 2026-11-23): typed payment words could
 * override or contradict Point 2, which is the single source of truth.
 * "COD" is included — the only COD statement on a document is the
 * generated Remarks row from the structured term.
 */
const BLOCKED_NOTE_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: "Net <days>", pattern: /\bnet\s*\d+\b/gi },
  { label: "50/50", pattern: /\b50\s*\/\s*50\b/g },
  { label: "down payment", pattern: /\bdown\s+payment\b/gi },
  { label: "upfront", pattern: /\bupfront\b/gi },
  { label: "COD", pattern: /\bcod\b/gi },
];

/** The blocked payment-term phrases present in a free-text note, if any. */
export function findBlockedPaymentTerms(text?: string | null): string[] {
  if (!text) return [];
  const found: string[] = [];
  for (const { label, pattern } of BLOCKED_NOTE_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) found.push(label);
  }
  return found;
}

/**
 * The save-layer companion (lawyer ruling 2026-11-23; specced in the
 * PR #290 build record, built by the run-79 fix plan's Fix 1): the
 * refusal message for a free-text note carrying a blocked payment-term
 * phrase, or null when the note is clean. Saves are REFUSED with this
 * message and nothing is written \u2014 stored notes are never silently
 * rewritten; sanitizePrintedNotes below is what protects documents
 * from notes saved before this guard existed.
 */
export function blockedPaymentTermsMessage(text?: string | null): string | null {
  const found = findBlockedPaymentTerms(text);
  if (!found.length) return null;
  return `Notes can't include payment terms (${found.join(", ")}). Put payment terms in the Terms field \u2014 they print in the Terms of Sale.`;
}

/**
 * The notes text as it may print: blocked payment-term phrases removed
 * (the stored notes are never changed). Returns null when nothing
 * printable remains. Applied by every print model that carries the
 * quote's free-text notes, so a contradiction cannot reach a customer
 * document even from notes saved before this guard existed.
 */
export function sanitizePrintedNotes(notes?: string | null): string | null {
  if (!notes) return null;
  let out = notes;
  for (const { pattern } of BLOCKED_NOTE_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, "");
  }
  const lines = out
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t]+/g, " ")
        .replace(/ +([.,;:!?])/g, "$1")
        .trim(),
    )
    .filter(Boolean);
  const joined = lines.join("\n").trim();
  return joined ? joined : null;
}

/**
 * Point 3 — lead time, cancellation & returns. With a figure, the estimate
 * is in business days from order confirmation and receipt of the required
 * down payment, subject to supplier stock. Without a figure, the no-figure
 * variant prints.
 */
export function quoteSoTermsPoint3(
  leadTimeDays?: number | null,
  wording: TermsWording = FALLBACK_TERMS_WORDING,
): string {
  if (leadTimeDays != null) {
    return wording.termsPoint3WithLeadTime.replace("{days}", String(leadTimeDays));
  }
  return wording.termsPoint3NoLeadTime;
}

/** Point 4 — delivery inspection & problem reporting (physical delivery only). */
export const QUOTE_SO_TERMS_POINT_4 =
  "On delivery, note any missing boxes or visible damage on the Delivery Receipt. Report visible damage within 24 hours, and missing or wrong contents within 3 days, to sales@haciensolutions.com or Viber, with photos. Your legal rights for hidden defects are not affected.";

/**
 * Point 5 — warranty period (finding 213, task 5.10). The old text stated
 * NO warranty period: it deferred to "specific warranty notes on this
 * quotation" and to the manufacturer's warranty without saying the
 * manufacturer's period is the period. The position is now stated
 * plainly, without inventing a specific period the business has not
 * ruled: for goods (5A) the manufacturer's or distributor's warranty
 * period applies and HACIEN handles the claim (the dead-on-arrival
 * sentence is unchanged); for services (5B) there is no manufacturer
 * period — the services are performed to the agreed scope and the
 * workmanship reporting window is the stated 7 days from completion
 * (unchanged). Per-quote warranty notes still print as their own notes
 * block on the document; point 5 no longer defers to them.
 *
 * Stored-body handling (the task 5.9 lesson, applied the same way as
 * TERMS_POINT1_DELIVERY_LEGACY): the old deferral texts survive verbatim
 * in every settings version stored before this change, including
 * versions pinned on already-issued documents, so the legacy clause of
 * each variant is replaceable at render time exactly like the new
 * default text — stored and pinned wordings render the new statement
 * with no data migration. A settings-customised body that contains
 * NEITHER clause is printed verbatim: the transform never invents
 * wording in a body an admin rewrote.
 */
export const TERMS_POINT5_GOODS_LEGACY =
  "Unless specific warranty notes on this quotation state otherwise, warranty is the manufacturer's or distributor's, and we handle the claim for you. If a hardware item is dead on arrival, report it within 7 days and return shipping is free.";
export const TERMS_POINT5_SERVICES_LEGACY =
  "Unless specific warranty notes on this quotation state otherwise, services are performed in line with the agreed scope on this quotation; report any workmanship issue within 7 days of completion so we can inspect and remedy the affected work.";

const TERMS_POINT5_GOODS_LEGACY_CLAUSE =
  "Unless specific warranty notes on this quotation state otherwise, warranty is the manufacturer's or distributor's, and we handle the claim for you.";
const TERMS_POINT5_GOODS_PERIOD_CLAUSE =
  "The warranty period is the manufacturer's or distributor's warranty period, and we handle the claim for you.";
const TERMS_POINT5_SERVICES_LEGACY_CLAUSE =
  "Unless specific warranty notes on this quotation state otherwise, services are performed in line with the agreed scope on this quotation; report any workmanship issue within 7 days of completion so we can inspect and remedy the affected work.";
const TERMS_POINT5_SERVICES_PERIOD_TEXT =
  "Services are performed in line with the agreed scope on this quotation; report any workmanship issue within 7 days of completion so we can inspect and remedy the affected work.";

export function quoteSoTermsPoint5(
  isServicesOnly?: boolean,
  wording: TermsWording = FALLBACK_TERMS_WORDING,
  documentType: TermsDocumentType = "quote",
): string {
  const stored = isServicesOnly
    ? wording.termsPoint5Services
    : wording.termsPoint5Goods;
  const stated = stored
    .replace(TERMS_POINT5_GOODS_LEGACY_CLAUSE, TERMS_POINT5_GOODS_PERIOD_CLAUSE)
    .replace(TERMS_POINT5_SERVICES_LEGACY_CLAUSE, TERMS_POINT5_SERVICES_PERIOD_TEXT);
  return inDocumentVoice(stated, documentType);
}

/** Point 6 — withholding tax (business/government customers only). */
export const QUOTE_SO_TERMS_POINT_6 =
  "If you withhold tax, tell us before paying and give us a signed BIR Form 2307 upon payment. Without it, the withheld amount stays unpaid.";

/** Point 7 — ownership, late payment & court venue (always prints). */
export const QUOTE_SO_TERMS_POINT_7 =
  "HACIEN keeps ownership of the goods until they are fully paid. Accounts unpaid past their due date are charged 24% interest a year, plus 25% attorney's fees if we must go to court. Any case is filed in the proper courts of Pasig City. Full Terms of Sale apply: haciensolutions.com/terms-of-sale.";

/** Fallback wording for snapshot-less callers, assembled from the settled
 * constants above (the settings seed copies them verbatim). */
export const FALLBACK_TERMS_WORDING: TermsWording = {
  termsHeading: TERMS_AND_CONDITIONS_HEADING,
  termsPoint1ValidityDefault:
    "This quotation is valid for 15 days unless the quote states otherwise.",
  termsPoint1ValidityCustom: "This quotation is valid for {days} days.",
  termsPoint1Body:
    "Prices are in PHP. HACIEN is NON-VAT registered. No delivery fee is charged on this document; any delivery cost is at our expense. Prices of imported items may change if the exchange rate moves before we order. If they do, we will send a revised quotation first.",
  termsPoint2Upfront:
    "Payment: 100% payment upon order confirmation, before we place the supplier or license order.",
  termsPoint2FiftyFifty:
    "Payment: 50% down payment upon order confirmation (before we place the supplier order), and 50% on delivery.",
  termsPoint2Net30:
    "Payment: Net 30 calendar days from delivery and invoice date (for approved corporate and government accounts).",
  termsPoint2Cod: COD_POINT2_TEXT,
  termsPaymentAntiFraud: PAYMENT_ANTI_FRAUD,
  termsCustomTermsAntiFraud: CUSTOM_TERMS_ANTI_FRAUD,
  termsPoint3WithLeadTime:
    "Estimated lead time: {days} business days from our order confirmation and receipt of required down payment, subject to supplier stock. Lead times are estimates, not fixed deadlines. Every item is ordered for you, so an order can't be cancelled once we place the supplier order, and we don't accept change-of-mind returns. Defective, damaged or wrong items are repaired, replaced or refunded as the law requires.",
  termsPoint3NoLeadTime:
    "Lead times are estimates, not fixed deadlines, and are subject to supplier stock. Every item is ordered for you, so an order can't be cancelled once we place the supplier order, and we don't accept change-of-mind returns. Defective, damaged or wrong items are repaired, replaced or refunded as the law requires.",
  termsPoint4: QUOTE_SO_TERMS_POINT_4,
  termsPoint5Goods:
    "The warranty period is the manufacturer's or distributor's warranty period, and we handle the claim for you. If a hardware item is dead on arrival, report it within 7 days and return shipping is free.",
  termsPoint5Services:
    "Services are performed in line with the agreed scope on this quotation; report any workmanship issue within 7 days of completion so we can inspect and remedy the affected work.",
  termsPoint6: QUOTE_SO_TERMS_POINT_6,
  termsPoint7: QUOTE_SO_TERMS_POINT_7,
};

export type TermsBlockInput = {
  /** Which document the block prints on (default "quote"). Points 1 and 5
   * render in that document's voice; all other points are identical. */
  documentType?: TermsDocumentType;
  validityDays?: number | null;
  /** The quote's payment-terms string (a Settings option such as "COD", or custom text). */
  paymentTerms?: string | null;
  /** Estimated lead time in business days. Null = no figure (no-figure variant). */
  leadTimeDays?: number | null;
  /** True when every line on the quote is a service (no goods lines). */
  isServicesOnly?: boolean;
  /** True when the customer is a private individual buying for personal use. */
  isIndividual?: boolean;
  /** The document's delivery-fee line total (see deliveryFeeLineTotal),
   * formatted like print money, or null when the document carries no
   * delivery-fee line. Drives Point 1's delivery-fee sentence. */
  deliveryFeeAmount?: string | null;
};

/**
 * Return the terms points as strings, each prefixed with its point number.
 * Points keep their numbers when one is omitted: point 4 is skipped on
 * services-only quotes (no physical delivery), point 6 is skipped for
 * private individuals — the remaining points are NOT renumbered.
 */
export function buildQuoteSoTermsPoints(
  input: TermsBlockInput = {},
  wording: TermsWording = FALLBACK_TERMS_WORDING,
): string[] {
  const documentType = input.documentType ?? "quote";
  const points: string[] = [
    `1. ${quoteSoTermsPoint1(input.validityDays, wording, documentType, input.deliveryFeeAmount)}`,
    `2. ${quoteSoTermsPoint2(input.paymentTerms, wording)}`,
    `3. ${quoteSoTermsPoint3(input.leadTimeDays, wording)}`,
  ];
  if (!input.isServicesOnly) {
    points.push(`4. ${wording.termsPoint4}`);
  }
  points.push(`5. ${quoteSoTermsPoint5(input.isServicesOnly, wording, documentType)}`);
  if (!input.isIndividual) {
    points.push(`6. ${wording.termsPoint6}`);
  }
  points.push(`7. ${wording.termsPoint7}`);
  return points;
}

/**
 * Backwards-compatible wrapper: the default block for a validity-days-only
 * caller (no payment terms, no lead time, goods, business customer).
 * Kept for the print fallback and existing callers.
 */
export function getQuoteSoTermsPoints(
  validityDays?: number | null,
  wording: TermsWording = FALLBACK_TERMS_WORDING,
  documentType: TermsDocumentType = "quote",
): string[] {
  return buildQuoteSoTermsPoints({ validityDays, documentType }, wording);
}

/** Default 7-point terms block for quotes using the standard 15-day validity (quote voice). */
export const QUOTE_SO_TERMS_BLOCK = getQuoteSoTermsPoints(
  DEFAULT_SETTINGS.quotes.defaultValidityDays,
);
