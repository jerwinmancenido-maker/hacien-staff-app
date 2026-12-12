import Link from "next/link";
import { formatDate, formatPeso } from "@/lib/format";
import { formatBookletNumber } from "@/lib/billing/booklet";
import type { RegisterConfig } from "@/lib/books/config";
import {
  CASH_COLLECTED_TOTAL_LABEL,
  INVOICED_TOTAL_LABEL,
  SOURCE_LABELS,
  type BookRegister,
} from "@/lib/books/registers";
import { EmptyState } from "@/components/ui";
import { BookIcon } from "@/components/Icons";
import { ListPager, type ListPagerProps } from "@/components/ListPager";

const day = (ymdStr: string) => formatDate(new Date(`${ymdStr}T00:00:00.000Z`));

// F3 (finding 1287): the registers' shared documentNumber value stays raw in
// services/books.ts (it also feeds the print register + CSV, whose bytes must
// not change), so the screen pads the booklet INV- serial at display only.
const padInv = (s: string): string =>
  s.replace(/\bINV-(\d+)\b/g, (_m, n: string) => `INV-${formatBookletNumber(Number(n))}`);

// Column-priority classes for the register tables (the shared demotion layer
// in globals.css). F1 (finding 1279): on the sales register only, Date and
// Particulars demote off at phone width so Amount + EWT land on screen at
// 390px; every other register keeps its exact previous classes.
// P3-B (#56 census, post-P3-A full-size phone text): the same failure reached
// every register — disbursements pushed Amount + EWT fully off screen, sales
// and journal left EWT half-cut, purchases pushed Amount off — so the F1
// demotion generalises: Particulars demotes off on every register, Date
// demotes off on every register too (round 2's per-column probe showed
// purchases keeping Date left its Amount straddling at 411px; the registers
// are period-filtered lists and the document number carries the row's
// identity), and Party caps instead of running wide. What stays on screen at 390px on every register: Document no.,
// Party, Amount, and EWT where the register has one. Screen-only: this
// component feeds only the screen register (the print register and CSV are
// separate and keep every column), and the footer composes the same classes
// so the totals stay aligned with the visible grid.
function colClass(config: RegisterConfig, c: RegisterConfig["columns"][number]): string | undefined {
  if (c.key === "particulars") return "col-phone-hide";
  if (c.key === "date") return "col-phone-hide";
  if (c.key === "source") return "col-tab-hide";
  if (c.key === "party" && config.key === "journal") return "col-tab-hide";
  if (c.key === "party") return "col-phone-cap";
  if (c.align === "right") return "num";
  return undefined;
}

function cell(row: BookRegister["rows"][number], key: RegisterConfig["columns"][number]["key"]): string {
  switch (key) {
    case "date":
      return day(row.date);
    case "documentNumber":
      return padInv(row.documentNumber);
    case "party":
      return row.party;
    case "particulars":
      return padInv(row.particulars);
    case "amount":
      return formatPeso(row.amount);
    case "ewt":
      return row.ewt != null && row.ewt !== "" ? formatPeso(row.ewt) : "—";
    case "source":
      return SOURCE_LABELS[row.kind];
  }
}

function TotalRow({
  config,
  label,
  amount,
  ewt,
}: {
  config: RegisterConfig;
  label: string;
  amount: string;
  ewt: string;
}) {
  return (
    <tr>
      {config.columns.map((c) => {
        // F-4 (finding 1353): the footer composes the same colClass() demotion
        // as the body rows, so at narrow widths it drops exactly the columns
        // the body dropped instead of running wider than the visible grid.
        const cls = colClass(config, c);
        if (c.key === "amount") {
          return (
            <td key={c.key} className={cls ? `${cls} strong` : "strong"}>
              {formatPeso(amount)}
            </td>
          );
        }
        if (c.key === "ewt") {
          return (
            <td key={c.key} className={cls ? `${cls} strong` : "strong"}>
              {formatPeso(ewt)}
            </td>
          );
        }
        if (c.key === "particulars") {
          return (
            <td key={c.key} className={cls ? `${cls} strong` : "strong"}>
              {label}
            </td>
          );
        }
        return <td key={c.key} className={cls} />;
      })}
    </tr>
  );
}

export function BooksRegisterTable({
  config,
  register,
  pager,
}: {
  config: RegisterConfig;
  register: BookRegister;
  /**
   * F-1 (finding 1354): when set, the rows handed in are ONE page of the
   * register and the shared list pager renders under the table. The
   * register's totals and rowCount stay full-period — only the rendered
   * rows are paged, so the period totals in the footer never change.
   */
  pager?: ListPagerProps;
}) {
  if (register.rowCount === 0) {
    return <EmptyState icon={<BookIcon size={20} />} title="Nothing in this period" line={config.emptyFeeds} />;
  }

  const hasEwt = config.columns.some((c) => c.key === "ewt");
  const sales = register.salesPeriodTotals;

  return (
    <>
      <div className="table-wrap">
        <table className="list" aria-label={config.title}>
          <thead>
            <tr>
              {config.columns.map((c) => (
                <th key={c.key} className={colClass(config, c)}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {register.rows.map((r) => (
              <tr key={`${r.kind}-${r.id}`}>
                {config.columns.map((c) => {
                  const value = cell(r, c.key);
                  if (c.key === "documentNumber") {
                    return (
                      <td key={c.key} data-col="number">
                        {r.href ? <Link className="link" href={r.href}>{value}</Link> : value}
                      </td>
                    );
                  }
                  return (
                    <td
                      key={c.key}
                      className={colClass(config, c)}
                      data-col={c.key === "date" ? "date" : undefined}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            {sales ? (
              <>
                <TotalRow
                  config={config}
                  label={INVOICED_TOTAL_LABEL}
                  amount={sales.invoicedAmount}
                  ewt={sales.invoicedEwt}
                />
                <TotalRow
                  config={config}
                  label={CASH_COLLECTED_TOTAL_LABEL}
                  amount={sales.collectedAmount}
                  ewt={sales.collectedEwt}
                />
              </>
            ) : register.periodAmountTotal != null ? (
              <TotalRow
                config={config}
                label="Period total"
                amount={register.periodAmountTotal}
                ewt={register.periodEwtTotal ?? "0.00"}
              />
            ) : null}
          </tfoot>
        </table>
      </div>
      {pager && <ListPager {...pager} />}
      {sales && (
        <p className="faint small" style={{ marginTop: 8 }} role="note">
          Draft figures under the banner above — Invoiced and Collected are listed separately on purpose. Neither is a tax
          basis; confirm with accountant/RDO.
        </p>
      )}
      <p className="faint small" style={{ marginTop: 12 }}>
        {register.rowCount} row{register.rowCount === 1 ? "" : "s"} · Voided records are shown at ₱0.00 and left out of the totals. · each document no. opens
        the source record
        {hasEwt ? " · EWT is expanded withholding tax where recorded" : ""}.
      </p>
    </>
  );
}
