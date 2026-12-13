// Letterhead helpers: map Settings → print company block; warn when TIN/address missing.

import type { Settings } from "@/lib/settings/schema";
import { accountNumberForPrint } from "./account-number";
import { printTaxLabel } from "./tax-wording";
import type { PaperSize, PrintCompanyBlock, PrintPaymentInstruction } from "./types";

export type CompanySettings = Settings["company"];
export type PrintSettings = Settings["print"];
export type IdentitySettings = Settings["identity"];
export type WordingSettings = Settings["wording"];
export type TaxYearSettings = Settings["taxYear"];

export function missingCompanyPrintFields(company: CompanySettings): string[] {
  const missing: string[] = [];
  if (!company.tin?.trim()) missing.push("TIN");
  if (!company.address?.trim()) missing.push("address");
  return missing;
}

/** Human warning for the Settings page and print toolbar — names only what is missing. */
export function missingCompanyWarning(company: CompanySettings): string | null {
  return missingFieldsPrintWarning(missingCompanyPrintFields(company));
}

/**
 * Print toolbar / confirm copy: name only the fields that are actually missing
 * (TIN, address, or both) — same specificity as main.
 */
export function missingFieldsPrintWarning(missing: readonly string[]): string | null {
  if (missing.length === 0) return null;
  if (missing.includes("TIN") && missing.length === 1) return "Add your TIN so it prints on documents.";
  if (missing.includes("address") && missing.length === 1) return "Add your address so it prints on documents.";
  return `Add your ${missing.join(" and ")} so ${missing.length > 1 ? "they" : "it"} print${missing.length > 1 ? "" : "s"} on documents.`;
}

/** Confirm dialog when printing with missing letterhead fields. */
export function missingFieldsPrintConfirm(missing: readonly string[]): string | null {
  if (missing.length === 0) return null;
  if (missing.includes("TIN") && missing.length === 1) return "TIN is missing. Print anyway?";
  if (missing.includes("address") && missing.length === 1) return "Address is missing. Print anyway?";
  return "TIN and address are missing. Print anyway?";
}

/** Default letterhead mark from the HACIEN brand kit. Settings upload overrides. */
export const BRAND_LETTERHEAD_LOGO = "/brand/logo-full.svg";

const LETTERHEAD_FIELDS = [
  "name",
  "tradeName",
  "tin",
  "address",
  "phone",
  "email",
  "website",
  "logoStorageKey",
] as const satisfies readonly (keyof CompanySettings)[];

/**
 * Issued quote / SO letterhead: keep each non-blank pinned field, fall back to
 * current Settings field-by-field when the pin is blank. Issued docs are records
 * and must not change on reprint after a Settings rename or TIN change.
 * Call with `pinned = null` for PO / billing (current Settings only).
 */
export function mergeCompanyLetterhead(
  pinned: CompanySettings | null | undefined,
  current: CompanySettings,
): CompanySettings {
  if (!pinned) return { ...current };
  const merged = { ...current };
  for (const key of LETTERHEAD_FIELDS) {
    const value = pinned[key];
    if (typeof value === "string" && value.trim()) merged[key] = value;
  }
  return merged;
}

export function printCompanyBlock(
  company: CompanySettings,
  wording?: WordingSettings,
  taxYear?: TaxYearSettings,
): PrintCompanyBlock {
  return {
    registeredName: company.name,
    // Derived from the tax category (plan section 4.3) — NEVER from
    // the retired free-text wording.nonVatLabel leaf, which print no
    // longer reads. No taxYear supplied => no label: derive-or-
    // nothing, never a fallback to a stale category label.
    nonVatLabel: taxYear ? printTaxLabel(taxYear.isVatRegistered) : "",
    tradeName: company.tradeName?.trim() || "",
    tin: company.tin?.trim() || "",
    address: company.address?.trim() || "",
    phone: company.phone?.trim() || "",
    email: company.email?.trim() || "",
    website: company.website?.trim() || "",
    // Settings logo wins; otherwise the brand kit full logo.
    logoUrl: company.logoStorageKey?.trim() ? "/files/company-logo" : BRAND_LETTERHEAD_LOGO,
  };
}

export function paymentInstructionsFromSettings(print: PrintSettings): PrintPaymentInstruction[] {
  const banks = (print.banks ?? []).map((b) => ({
    kind: "bank" as const,
    label: b.bankName,
    accountName: b.accountName,
    accountLast4: b.accountLast4,
    accountPrinted: accountNumberForPrint(b),
  }));
  const wallets = (print.eWallets ?? []).map((w) => ({
    kind: "ewallet" as const,
    label: w.provider,
    accountName: w.accountName,
    accountLast4: w.accountLast4,
    accountPrinted: accountNumberForPrint(w),
  }));
  return [...banks, ...wallets];
}

export function paperSizeFromSettings(print: PrintSettings): PaperSize {
  return print.paperSize === "Letter" ? "Letter" : "A4";
}

/**
 * The @page margin-box identity (Company Profile slice 2, census F1),
 * derived from Settings — never stored, so it cannot disagree with the
 * profile. `line` is the bottom-left footer on every printed page
 * (registered name, email, website — blank parts skipped); `mark` is the
 * pp-doc top-left strip mark: the black square plus the short name from
 * the identity section. Until this slice the line and mark were literals
 * in globals.css, stamped identically on every page regardless of
 * Settings.
 */
export function printFooterIdentity(
  company: CompanySettings,
  identity: IdentitySettings,
): { line: string; mark: string } {
  const displayName = company.name?.trim() || company.tradeName?.trim() || "";
  const bits = [displayName, company.email?.trim(), company.website?.trim()].filter(Boolean);
  const short = identity.appShortName?.trim();
  return { line: bits.join(" · "), mark: short ? `■ ${short}` : "" };
}

/** Short contact line under the thank-you footer. */
export function companyContactLine(company: CompanySettings): string {
  const bits = [company.phone?.trim(), company.email?.trim(), company.website?.trim()].filter(Boolean);
  return bits.length ? bits.join(" · ") : company.name;
}

export function watermarkForStatus(status: string): "DRAFT" | "VOID" | null {
  const s = status.toUpperCase();
  if (s === "VOID") return "VOID";
  if (s === "DRAFT") return "DRAFT";
  return null;
}
