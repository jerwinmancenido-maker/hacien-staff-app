import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { isBooksEnabled } from "@/lib/books/features";
import { SAWT_CSV_FORMAT_LABEL, TAX_WORKSHEET_BANNER, TAX_WORKSHEET_DISCLAIMER, TAX_WORKSHEET_PAGES } from "@/lib/tax/constants";
import { parseTaxQuarter } from "@/lib/tax/quarters";
import { getCustomer2307Worksheet } from "@/lib/services/tax-worksheets";
import { getSettingsSnapshot } from "@/lib/settings";
import { formatPeso } from "@/lib/format";
import { PrintButton } from "@/components/docs/PrintButton";
import { CompanyLetterhead } from "@/components/docs/CompanyLetterhead";
import { PrintHeaderRepeat } from "@/components/docs/PrintHeaderRepeat";
import { printCompanyBlock, printFooterIdentity } from "@/lib/print/company";
import { printGenericFooterCss } from "@/lib/print/strip-style";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: TAX_WORKSHEET_PAGES.received2307.title };

export default async function PrintCustomer2307Page({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; quarter?: string }>;
}) {
  const user = await requirePagePermission("view_books");
  if (!(await isBooksEnabled())) notFound();
  const sp = await searchParams;
  const period = parseTaxQuarter(sp.year, sp.quarter);
  const sheet = await getCustomer2307Worksheet(user, period.year, period.quarter);
  const { settings } = await getSettingsSnapshot();
  const company = settings.company;
  const q = `year=${period.year}&quarter=${period.quarter}`;

  return (
    <div className={`print-shell print-shell-${settings.print.paperSize.toLowerCase()}`}>
      <style>
        {printGenericFooterCss(printFooterIdentity(settings.company, settings.identity).line)}
      </style>
      <div className="print-toolbar no-print">
        <Link className="btn btn-secondary" href={`/books/tax/2307-received?${q}`}>
          Back to worksheet
        </Link>
        <PrintButton />
      </div>
      <div className="alert warn no-print" role="status">
        <b>{TAX_WORKSHEET_BANNER}</b>
      </div>
      <article className="print-doc books-register-doc">
        <PrintHeaderRepeat header={<CompanyLetterhead company={printCompanyBlock(company, settings.wording, settings.taxYear)} />}>
          <div className="print-doc-title">
            <h1>{TAX_WORKSHEET_PAGES.received2307.title}</h1>
            <div className="small muted">{TAX_WORKSHEET_DISCLAIMER}</div>
            <div className="small">
              {sheet.bounds.label} · SAWT-style · {SAWT_CSV_FORMAT_LABEL}
            </div>
            <div className="small books-draft-stamp">{TAX_WORKSHEET_BANNER}</div>
          </div>
        
        {sheet.rows.length === 0 ? (
          <p className="faint">{TAX_WORKSHEET_PAGES.received2307.empty}</p>
        ) : (
          <table className="books-register-table">
            <thead>
              <tr>
                <th className="col-customer">Customer</th>
                <th className="col-tin">TIN</th>
                <th className="col-atc">ATC</th>
                <th className="num col-income">Income</th>
                <th className="num col-tax">Tax withheld</th>
                <th className="col-status">2307</th>
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((r) => (
                <tr key={r.id}>
                  <td className="col-customer">{r.name}</td>
                  <td className="col-tin">{r.tin || "—"}</td>
                  <td className="col-atc">{r.atc || "—"}</td>
                  <td className="num col-income">{formatPeso(r.incomeAmount)}</td>
                  <td className="num col-tax">{formatPeso(r.taxWithheld)}</td>
                  <td className="col-status">{r.status}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>
                  <b>Totals</b>
                </td>
                <td className="num col-income">
                  <b>{formatPeso(sheet.totalIncome)}</b>
                </td>
                <td className="num col-tax">
                  <b>{formatPeso(sheet.totalTax)}</b>
                </td>
                <td className="col-status"></td>
              </tr>
            </tfoot>
          </table>
        )}
      </PrintHeaderRepeat>
      </article>
    </div>
  );
}
