import Link from "next/link";
import { PrintButton } from "@/components/docs/PrintButton";
import { ProfessionalPrintDocument } from "@/components/docs/ProfessionalPrintDocument";
import type { ProfessionalPrintModel } from "@/lib/print/types";
import { missingCompanyWarning, missingFieldsPrintWarning } from "@/lib/print/company";

export function PrintShell({
  backHref,
  doc,
  missing,
  canManageSettings,
  hideCounterpartyTin = false,
  taxCategoryWarning,
}: {
  backHref: string;
  doc: ProfessionalPrintModel;
  missing: string[];
  canManageSettings?: boolean;
  hideCounterpartyTin?: boolean;
  /**
   * The tax-category tripwire (plan section 4.7): staff-side only,
   * rendered in the no-print toolbar region — never inside the
   * document sheet, so it can never print onto a customer document.
   */
  taxCategoryWarning?: string | null;
}) {
  const warning = missingFieldsPrintWarning(missing);

  return (
    <div className={`print-shell print-shell-${doc.paperSize.toLowerCase()}`}>
      <div className="print-toolbar no-print">
        <Link className="btn btn-secondary" href={backHref}>
          Back
        </Link>
        <span className="small muted">
          {doc.number} · Choose &quot;Save as PDF&quot; in the print dialog. Paper: {doc.paperSize}. Turn off
          browser headers and footers.
        </span>
        <PrintButton missing={missing} documentTitle={doc.number} />
      </div>
      {warning && (
        <aside className="tax-cal-notice print-toolbar-alert no-print" role="status">
          <p className="tax-cal-notice-line">
            {warning}{" "}
            {canManageSettings ? (
              <Link href="/settings?tab=company">Settings → Company and letterhead</Link>
            ) : (
              "Ask an admin to fill in Print & company details."
            )}
          </p>
        </aside>
      )}
      {taxCategoryWarning && (
        <aside className="tax-cal-notice print-toolbar-alert no-print" role="status">
          <p className="tax-cal-notice-line">
            {taxCategoryWarning}{" "}
            {canManageSettings ? (
              <Link href="/settings?tab=tax">Settings → Tax year</Link>
            ) : (
              "Ask an admin to review the tax category in Settings."
            )}
          </p>
        </aside>
      )}
      <ProfessionalPrintDocument doc={doc} hideCounterpartyTin={hideCounterpartyTin} />
    </div>
  );
}

/** Keep helper import used by Settings preview. */
export { missingCompanyWarning };
