import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { booksDisclaimer, REGISTER_CONFIGS, REGISTER_KEYS } from "@/lib/books/config";
import { getSettingsSnapshot } from "@/lib/settings";
import { parseBooksPeriod } from "@/lib/books/period";
import { TAX_WORKSHEET_PAGES } from "@/lib/tax/constants";
import { TAX_CALENDAR_PAGE } from "@/lib/tax/calendar-constants";
import { formatDate } from "@/lib/format";
import { BookIcon, ClockIcon, CoinIcon, FileIcon } from "@/components/Icons";
import { BooksBanner } from "@/components/books/BooksBanner";
import { BooksNav } from "@/components/books/BooksNav";
import { PeriodCloseCard } from "@/components/books/PeriodCloseCard";
import { PageHeader } from "@/components/ui";
import { previousYearMonth, yearMonthOf } from "@/lib/period-close-shared";
import { isPeriodCloseEnabled, listPeriodLocks } from "@/lib/services/period-close";
import { listBusinesses } from "@/lib/services/businesses";
import { getHeldForOthers } from "@/lib/services/books";
import { formatPeso } from "@/lib/format";

const day = (ymd: string) => formatDate(new Date(`${ymd}T00:00:00.000Z`));

export default async function BooksHomePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const user = await requirePagePermission("view_books");
  const { settings } = await getSettingsSnapshot();
  const sp = await searchParams;
  const period = parseBooksPeriod(sp.from, sp.to);
  // Phase 4 #10 (P7): the Period close card renders only when the flag
  // is on; the flag is the LAST proof step, so the card appears then.
  const periodCloseOn = await isPeriodCloseEnabled();
  const periodLocks = periodCloseOn ? await listPeriodLocks() : [];
  // Entity wall (PR-B): the held-for-others card appears only once a
  // business exists in Settings AND money actually moved for one.
  const businesses = await listBusinesses();
  const held = businesses.length ? await getHeldForOthers(user, period.fromYmd, period.toYmd) : null;
  const heldHasMoney =
    held !== null &&
    (held.billsCount > 0 || held.paymentsCount > 0 || held.expensesCount > 0 || held.stillOwed !== "0.00");

  return (
    <>
      <PageHeader
        title="Books"
        subtitle={booksDisclaimer(settings.identity.appShortName, settings.taxYear.isVatRegistered)}
      />
      <BooksNav active="home" />
      <BooksBanner />
      {heldHasMoney && held && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Held for other businesses</h2>
          <p style={{ marginTop: 0 }}>
            Money recorded in this app for other businesses in this period. It is <b>not</b> in {settings.identity.appShortName}&apos;s
            registers, profit or tax figures — this card is here so the bank still adds up: bank balance =
            {settings.identity.appShortName}&apos;s books + held for others.
          </p>
          <ul className="plain-list" style={{ paddingLeft: 18, marginBottom: 0 }}>
            <li>
              Supplier bills recorded: <b>{formatPeso(held.billsRecorded)}</b> ({held.billsCount})
            </li>
            <li>
              Supplier payments made: <b>{formatPeso(held.paymentsMade)}</b> ({held.paymentsCount})
            </li>
            <li>
              Expenses recorded: <b>{formatPeso(held.expensesRecorded)}</b> ({held.expensesCount})
            </li>
            <li>
              Still owed to suppliers for other businesses (all dates): <b>{formatPeso(held.stillOwed)}</b>
            </li>
          </ul>
        </div>
      )}
      {periodCloseOn ? (
        <PeriodCloseCard
          locks={periodLocks.map((l) => ({
            yearMonth: l.yearMonth,
            closed: l.closed,
            closedAt: l.closedAt ? l.closedAt.toISOString() : null,
            reopenedAt: l.reopenedAt ? l.reopenedAt.toISOString() : null,
            reopenReason: l.reopenReason,
          }))}
          isAdmin={user.active && user.isAdmin}
          defaultMonth={previousYearMonth(yearMonthOf(new Date()))}
        />
      ) : null}
      <div className="card">
        <p style={{ marginTop: 0 }}>
          Build book-style registers from records you already entered. Pick a register, check the dates
          (defaults to this month in Manila time), then Print/PDF or Export CSV.
        </p>
        <p className="faint small" style={{ marginBottom: 0 }}>
          Period shown: <b>{day(period.fromYmd)}</b> – <b>{day(period.toYmd)}</b>
          {period.isDefaultMonth ? " (current month)" : ""}.
        </p>
      </div>
      <div className="stat-grid">
        {REGISTER_KEYS.map((key) => {
          const c = REGISTER_CONFIGS[key];
          const q = `?from=${period.fromYmd}&to=${period.toYmd}`;
          return (
            <Link key={key} className="card stat stat-link" href={`/books/${c.path}${q}`}>
              <div className="label books-tile-label">
                <BookIcon size={14} /> Register
              </div>
              <div className="value">{c.title}</div>
              <div className="foot">{c.subtitle}</div>
            </Link>
          );
        })}
        <Link className="card stat stat-link" href="/books/profit">
          <div className="label books-tile-label">
            <CoinIcon size={14} /> Report
          </div>
          <div className="value">Monthly profit</div>
          <div className="foot">Net profit for the month and margin by deal, with CSV export.</div>
        </Link>
        <Link className="card stat stat-link" href={TAX_WORKSHEET_PAGES.home.href}>
          <div className="label books-tile-label">
            <FileIcon size={14} /> Tax
          </div>
          <div className="value">{TAX_WORKSHEET_PAGES.home.title}</div>
          <div className="foot">{TAX_WORKSHEET_PAGES.home.subtitle}</div>
        </Link>
        <Link className="card stat stat-link" href={TAX_CALENDAR_PAGE.href}>
          <div className="label books-tile-label">
            <ClockIcon size={14} /> Tax
          </div>
          <div className="value">{TAX_CALENDAR_PAGE.title}</div>
          <div className="foot">{TAX_CALENDAR_PAGE.subtitle}</div>
        </Link>
      </div>
    </>
  );
}
