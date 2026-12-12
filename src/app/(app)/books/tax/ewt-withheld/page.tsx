import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import {
  QAP_CSV_FORMAT_LABEL,
  supplierEwtRdoNote,
  taxWorksheetDisclaimer,
  TAX_WORKSHEET_PAGES,
} from "@/lib/tax/constants";
import { getSettingsSnapshot } from "@/lib/settings";
import { parseTaxQuarter } from "@/lib/tax/quarters";
import { getSupplierEwtWorksheet } from "@/lib/services/tax-worksheets";
import { formatPeso } from "@/lib/format";
import { BooksNav } from "@/components/books/BooksNav";
import { TaxNav } from "@/components/books/TaxNav";
import { TaxQuarterFilters } from "@/components/books/TaxQuarterFilters";
import { TaxWorksheetBanner } from "@/components/books/TaxWorksheetBanner";
import { EmptyState, PageHeader } from "@/components/ui";
import { BookIcon } from "@/components/Icons";

export default async function SupplierEwtWorksheetPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; quarter?: string }>;
}) {
  const user = await requirePagePermission("view_books");
  const { settings } = await getSettingsSnapshot();
  const sp = await searchParams;
  const period = parseTaxQuarter(sp.year, sp.quarter);
  const sheet = await getSupplierEwtWorksheet(user, period.year, period.quarter);
  const q = `year=${period.year}&quarter=${period.quarter}`;

  return (
    <>
      <PageHeader title={TAX_WORKSHEET_PAGES.supplierEwt.title} subtitle={taxWorksheetDisclaimer(settings.identity.appShortName, settings.taxYear.isVatRegistered)} />
      <BooksNav active="tax" />
      <TaxNav active="supplierEwt" />
      <TaxWorksheetBanner />
      <div className="card">
        <TaxQuarterFilters
          basePath="/books/tax/ewt-withheld"
          year={period.year}
          quarter={period.quarter}
          exportHref={`/books/tax/ewt-withheld/export?${q}`}
          printHref={`/print/books/tax/ewt-withheld?${q}`}
        />
        <div className="alert warn" role="note" style={{ marginBottom: 12 }}>
          {supplierEwtRdoNote(settings.identity.appShortName)}
        </div>
        <p className="faint small">
          CSV export uses QAP-style column order — labelled <b>{QAP_CSV_FORMAT_LABEL}</b>. Period total tax{" "}
          <Link className="link" href="/payables/payments">{formatPeso(sheet.totalTax)}</Link> · base{" "}
          {formatPeso(sheet.totalBase)}.
        </p>
        {sheet.missingTinRecords.length > 0 && (
          <div className="alert warn" role="note" style={{ marginBottom: 12 }}>
            No TIN on file for{" "}
            {sheet.missingTinRecords.map((r, i) => (
              <span key={r.id}>
                {i > 0 ? ", " : ""}
                <Link className="link" href={r.href}>
                  {r.name}
                </Link>
              </span>
            ))}{" "}
            — these suppliers have EWT rows in this period, and the filed data stays incomplete until a TIN is added to the record.
          </div>
        )}

        <h3 style={{ marginTop: 8 }}>Monthly totals</h3>
        <table className="data-table">
          <thead>
            <tr>
              <th>Month</th>
              <th className="num">Base</th>
              <th className="num">Tax</th>
              <th className="num">Rows</th>
            </tr>
          </thead>
          <tbody>
            {sheet.monthlyTotals.map((m) => (
              <tr key={m.month}>
                <td>{m.label}</td>
                <td className="num">{formatPeso(m.base)}</td>
                <td className="num">{formatPeso(m.tax)}</td>
                <td className="num">{m.count}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h3>Quarterly totals ({period.year})</h3>
        <table className="data-table">
          <thead>
            <tr>
              <th>Quarter</th>
              <th className="num">Base</th>
              <th className="num">Tax</th>
              <th className="num">Rows</th>
            </tr>
          </thead>
          <tbody>
            {sheet.quarterlyTotals.map((qq) => (
              <tr key={qq.quarter}>
                <td>
                  <Link className="link" href={`/books/tax/ewt-withheld?year=${period.year}&quarter=${qq.quarter}`}>{qq.label}</Link>
                </td>
                <td className="num">{formatPeso(qq.base)}</td>
                <td className="num">{formatPeso(qq.tax)}</td>
                <td className="num">{qq.count}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h3>Detail — {sheet.bounds?.label ?? period.year}</h3>
        {sheet.rows.length === 0 ? (
          <EmptyState icon={<BookIcon size={20} />} title="No supplier EWT this period" line={TAX_WORKSHEET_PAGES.supplierEwt.empty} />
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>TIN</th>
                <th>ATC</th>
                <th className="num">Base</th>
                <th>Rate</th>
                <th className="num">Tax</th>
                <th>Payment</th>
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link className="link" href={`/suppliers/${r.supplierId}`}>{r.name}</Link>
                  </td>
                  <td>{r.tin || "—"}</td>
                  <td>{r.atc || "—"}</td>
                  <td className="num">{formatPeso(r.base)}</td>
                  <td>{(Number(r.rate) * 100).toFixed(2)}%</td>
                  <td className="num">
                    <Link className="link" href={r.href}>{formatPeso(r.tax)}</Link>
                  </td>
                  <td className="small">
                    <Link className="link" href={r.href}>
                      {r.paymentNumber} · {r.paymentDate}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>
                  <b>Totals</b>
                </td>
                <td className="num">
                  <b>{formatPeso(sheet.totalBase)}</b>
                </td>
                <td></td>
                <td className="num">
                  <b>{formatPeso(sheet.totalTax)}</b>
                </td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </>
  );
}
