// Shared company letterhead for every print: the 10 professional documents
// (via ProfessionalPrintDocument) and the 5 book/tax prints (via their own
// pages) all render this one component, so the letterhead cannot drift
// between prints. Letterhead Template v3 layout: logo left, company details
// right-aligned (CSS in globals.css); the NON-VAT tag stays in the TIN row.

import { BRAND_LETTERHEAD_LOGO } from "@/lib/print/company";
import { LetterheadLogo } from "./LetterheadLogo";
import type { ProfessionalPrintModel } from "@/lib/print/types";

export function CompanyLetterhead({ company }: { company: ProfessionalPrintModel["company"] }) {
  // Registered name is kept for the logo's alt text only — the visible name
  // line above the address was removed (owner 2026-11-07): the logo already
  // carries the HACIEN name, so the header goes straight to the address.
  const companyLine = company.registeredName.trim() || company.tradeName.trim() || "—";
  const contactBits = [company.email?.trim(), company.phone?.trim()].filter(Boolean);
  // Settings upload overrides; otherwise brand kit logo-full.svg (SVG only — never retype HACIEN).
  const logoSrc = company.logoUrl?.trim() || BRAND_LETTERHEAD_LOGO;
  const isBrandLogo = logoSrc === BRAND_LETTERHEAD_LOGO || logoSrc.startsWith("/brand/");
  // Derived label only (plan section 4.3): an empty/absent label
  // renders NO span — never a constant fallback to a stale category.
  const label = company.nonVatLabel ?? "";
  return (
    <div className="pp-letterhead">
      <div className="pp-letterhead-row">
        <div className="pp-logo-clearspace" title="Clear space = 2× blue square (≈2.2 mm at 45 mm width)">
          <LetterheadLogo src={logoSrc} alt={companyLine} isBrandLogo={isBrandLogo} />
        </div>
        <div className="pp-letterhead-text">
          {/* Empty address/TIN: omit the line. Warning lives only in PrintShell toolbar. */}
          {company.address ? <div className="pp-pre">{company.address}</div> : null}
          <div className="pp-tin-row">
            {company.tin ? <span>TIN {company.tin}</span> : null}
            {label ? <span className="pp-nonvat">{label}</span> : null}
          </div>
          {contactBits.length > 0 && <div className="pp-contact-bits">{contactBits.join(" · ")}</div>}
        </div>
      </div>
    </div>
  );
}
