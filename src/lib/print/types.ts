// Shared shape for every professional print / PDF document.

import type { PrintDocKind } from "./tax-wording";

export type PaperSize = "A4" | "Letter";

export type PrintCompanyBlock = {
  registeredName: string;
  /** Letterhead registration label, DERIVED from the tax category by
   * printCompanyBlock (never free text). Empty or absent => no label
   * renders — the letterhead never falls back to a stale category. */
  nonVatLabel?: string;
  tradeName: string;
  tin: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  /** Public URL for the logo image, or null to fall back to the name. */
  logoUrl: string | null;
};

export type PrintPartyBlock = {
  label: string;
  name: string;
  tin: string | null;
  billingAddress: string | null;
  deliveryAddress: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
};

export type PrintMetaRow = { label: string; value: string };

/**
 * One member (part) of a lot line on a print: its title (the first line of
 * the member's description), its spec lines (the rest), and its OWN qty/unit
 * inside one lot. By design this type has NO price, cost or supplier fields,
 * so none of those can ever leak onto a customer print.
 */
export type PrintLotPart = {
  title: string;
  specs: string[];
  qty: string;
  unit: string;
};

export type PrintLineItem = {
  description: string;
  /** Optional secondary line under the description (never cost/margin). */
  detail?: string | null;
  qty: string;
  unit: string;
  unitPrice: string;
  amount: string;
  /**
   * Lot (bundle) lines only: the member parts, printed one row each inside
   * the lot's block — the lot's own title row does NOT print (the lot's name
   * rides on the quote Subject) and the # / Unit Price / Amount cells merge
   * across the parts (owner design 2026-11-09). The lot's qty is always 1,
   * so Unit Price and Amount are the same figure — arithmetic, not
   * duplication.
   */
  components?: PrintLotPart[];
};

export type PrintMoneyLine = { label: string; amount: string; emphasize?: boolean };

/** One row of the billing statement's printed payment schedule (item 14). */
export type PrintPaymentScheduleRow = {
  /** What this row pays, e.g. "50% — down payment". */
  label: string;
  /** When it is due: a milestone ("On delivery") or a date (Net 30). */
  due: string;
  /** Money string, 2 decimals — formatted with formatPeso at render. */
  amount: string;
};

export type PrintSignatory = {
  role: "Prepared by" | "Approved by" | "Received by" | "Conforme";
  name: string | null;
  /** Job title / position from the user profile when set. */
  position?: string | null;
  /** S-70: uploaded signature image URL for this signatory, if any. */
  signatureUrl?: string | null;
  /** S-70: date/time line under the name (e.g. approval time). */
  date?: string | null;
};

/** Statement-style ledger line (SOA). */
export type PrintLedgerLine = {
  date: string;
  description: string;
  charges: string | null;
  credits: string | null;
  balance: string;
};

export type PrintPaymentInstruction = {
  kind: "bank" | "ewallet";
  label: string;
  accountName: string;
  /** Last 4 digits (always available). */
  accountLast4: string;
  /**
   * What to print: `****1234` by default, or the full number when the per-account
   * "Print full account number" toggle is ON and a full number was entered.
   * Fixtures/snapshots must only ever use the masked form.
   */
  accountPrinted: string;
};

export type ProfessionalPrintModel = {
  kind: PrintDocKind;
  paperSize: PaperSize;
  title: string;
  number: string;
  date: string;
  status: string;
  /**
   * When true, the printed document omits the internal status (WON / OPEN / …).
   * Screen toolbars may still show it.
   */
  hideStatus?: boolean;
  watermark: "DRAFT" | "VOID" | null;
  company: PrintCompanyBlock;
  party: PrintPartyBlock;
  meta: PrintMetaRow[];
  /**
   * Optional full-width subject line above the items table (quotes).
   * Kept out of the narrow right meta column so long subjects don't wrap badly.
   */
  subject?: string | null;
  /** Line items table; omit for pure ledger statements. */
  items?: PrintLineItem[];
  /** Unit price column header (e.g. "Unit price" vs "Unit cost"). */
  unitPriceLabel?: string;
  /** When true, omit unit-price and amount columns (e.g. RR qty-only). */
  hideLineAmounts?: boolean;
  totals?: PrintMoneyLine[];
  totalInWords?: string;
  /** Statement of account ledger. */
  ledger?: {
    openingBalance: string;
    lines: PrintLedgerLine[];
    closingBalance: string;
    aging?: { label: string; amount: string }[];
  };
  terms?: string | null;
  /** Billing statements only: the payment-schedule rows printed under
   * the terms when the order's terms are COD / 50-50 / Net 30 (item 14).
   * Null/absent = no table — the print is then byte-identical to before
   * this item. Gross Total only; withholding never prints. */
  paymentSchedule?: PrintPaymentScheduleRow[] | null;
  termsBlock?: string[] | null;
  versionLine?: string | null;
  validity?: string | null;
  notes?: string | null;
  deliveryNotes?: string | null;
  warrantyNotes?: string | null;
  paymentInstructions?: PrintPaymentInstruction[];
  signatories?: PrintSignatory[];
  /** S-70: line printed under the signatures (quote approval note). */
  generatedNote?: string | null;
  thankYou?: boolean;
  /** Thank-you line text from the settings wording section (thankYou stays the on/off toggle). */
  thankYouText?: string | null;
  /** Terms heading from the settings wording section (quote / SO prints). */
  termsHeading?: string | null;
  /** @page footer identity from the pinned Settings (Company Profile
   * slice 2): bottom-left line + top-left mark for the emitted @page rules. */
  pageFooterLine?: string | null;
  pageFooterMark?: string | null;
  /** Extra legal / tax lines (from tax-wording module). */
  taxLines: string[];
  /** Optional EWT/2307 note on supplier payment vouchers. */
  ewtNote?: string | null;
  qrSvg?: string | null;
  termsUrl?: string | null;
  contactLine: string;
};
