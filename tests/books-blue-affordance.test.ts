import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Task 7.3 (findings 702, 714, 721, 740 — Books family blue uniformity):
// inside the Books family, interactive elements rendered in ink instead of
// the app's standard blue affordance — register/document links were bare
// <Link>s (ink under a{color:inherit}) and each surface's primary form
// action was a white .btn-secondary, so Sales register / Monthly profit /
// Operations / Reminders measured 0 blue-colour interactive elements in
// run 122 while Books home (7, via .link card links) and the tax calendar
// (blue .btn primaries) carried the standard treatment. This pin holds the
// treatment in place: content links carry .link (color: var(--blue)), each
// surface's primary submit carries .btn (blue fill), and the secondary
// actions (Export CSV / Print) deliberately stay .btn-secondary.
const read = (rel: string) =>
  readFileSync(join(process.cwd(), rel), "utf8")
    // Strip block and line comments so comment text can neither pass nor fail the pin.
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

const registerTable = read("src/components/books/BooksRegisterTable.tsx");
const periodFilters = read("src/components/books/BooksPeriodFilters.tsx");
const profit = read("src/app/(app)/books/profit/page.tsx");
const operations = read("src/app/(app)/books/operations/page.tsx");
const reconciliation = read("src/app/(app)/books/reconciliation/page.tsx");
const reminders = read("src/app/(app)/reminders/page.tsx");
const taxIncome = read("src/app/(app)/books/tax/income/page.tsx");
const tax2307 = read("src/app/(app)/books/tax/2307-received/page.tsx");
const taxEwt = read("src/app/(app)/books/tax/ewt-withheld/page.tsx");
const taxSalesSummary = read("src/app/(app)/books/tax/sales-summary/page.tsx");
const taxCalendar = read("src/app/(app)/books/tax/calendar/page.tsx");
const quarterFilters = read("src/components/books/TaxQuarterFilters.tsx");

describe("Books family blue affordance (task 7.3)", () => {
  it("register document-number links carry .link, with no bare register Link left", () => {
    expect(registerTable).toContain('<Link className="link" href={r.href}>{value}</Link>');
    expect(registerTable).not.toContain("<Link href={r.href}>");
  });

  it("period filters: Apply dates is the blue primary; Export/Print stay secondary", () => {
    expect(periodFilters).toContain('<button className="btn" type="submit">');
    expect(periodFilters).not.toContain('<button className="btn btn-secondary" type="submit">');
    expect(periodFilters).toContain('<a className="btn btn-secondary" href={exportHref}>');
    expect(periodFilters).toContain('<a className="btn btn-secondary" href={printHref}');
  });

  it("monthly profit: Show is the blue primary and both aging links carry .link", () => {
    expect(profit).toContain('<button className="btn" type="submit">');
    expect(profit).toContain('<Link className="link" href="/billing/aging">');
    expect(profit).toContain('<Link className="link" href="/payables/aging">');
    expect(profit).toContain('<Link className="btn btn-secondary" href={`/books/profit/export?month=${month}`}>');
  });

  it("operations: Show is the blue primary, Export stays secondary, and the official-profit reference is a .link to Monthly profit", () => {
    expect(operations).toContain('<button className="btn" type="submit">');
    expect(operations).toContain('<Link className="btn btn-secondary" href={`/books/operations/export?month=${month}`}>');
    expect(operations).toContain('<Link className="link" href="/books/profit">official net profit</Link>');
  });

  it("reconciliation: document links carry .link and Show is the blue primary", () => {
    expect(reconciliation).toContain('<Link className="link" href={r.href}>{r.number}</Link>');
    expect(reconciliation).not.toContain("<Link href={r.href}>");
    expect(reconciliation).toContain('<button className="btn" type="submit">');
  });

  it("reminders: the record link carries .link (Done/Undo keeps its settled secondary pill in ReminderDoneButton)", () => {
    expect(reminders).toContain('<Link className="link" href={reminderHref(r.entityType, r.entityId)}>');
    expect(reminders).not.toContain("<Link href={reminderHref(r.entityType, r.entityId)}>");
  });
});

describe("Books tax worksheet blue affordance (task 7.3, PR #474 fix round)", () => {
  it("income worksheet: amount links carry .link when not warn; the warn state stays red error", () => {
    expect(taxIncome).toContain('<Link href={href} className={warn ? "error" : "link"}>');
    expect(taxIncome).not.toContain('<Link href={href} className={warn ? "error" : undefined}>');
  });

  it("2307-received: totals cross-references, customer name, tax amount and collection number carry .link", () => {
    expect(tax2307).toContain('<Link className="link" href={`/billing/2307`}>{formatPeso(sheet.totalIncome)}</Link>');
    expect(tax2307).toContain('<Link className="link" href={`/billing/2307`}>{formatPeso(sheet.totalTax)}</Link>');
    expect(tax2307).toContain('<Link className="link" href={`/customers/${r.customerId}`}>{r.name}</Link>');
    expect(tax2307).toContain('<Link className="link" href={r.href}>{formatPeso(r.taxWithheld)}</Link>');
    expect(tax2307).toContain('<Link className="link" href={r.href}>');
    expect(tax2307).not.toContain("<Link href={`/billing/2307`}>");
    expect(tax2307).not.toContain("<Link href={`/customers/${r.customerId}`}>");
    expect(tax2307).not.toContain("<Link href={r.href}>");
  });

  it("ewt-withheld: period total, quarter self-link, supplier name, tax amount and payment number carry .link", () => {
    expect(taxEwt).toContain('<Link className="link" href="/payables/payments">{formatPeso(sheet.totalTax)}</Link>');
    expect(taxEwt).toContain('<Link className="link" href={`/books/tax/ewt-withheld?year=${period.year}&quarter=${qq.quarter}`}>{qq.label}</Link>');
    expect(taxEwt).toContain('<Link className="link" href={`/suppliers/${r.supplierId}`}>{r.name}</Link>');
    expect(taxEwt).toContain('<Link className="link" href={r.href}>{formatPeso(r.tax)}</Link>');
    expect(taxEwt).toContain('<Link className="link" href={r.href}>');
    expect(taxEwt).not.toContain('<Link href="/payables/payments">');
    expect(taxEwt).not.toContain("<Link href={`/suppliers/${r.supplierId}`}>");
    expect(taxEwt).not.toContain("<Link href={r.href}>");
  });

  it("sales-summary: year total, monthly gross and Sales register links carry .link", () => {
    expect(taxSalesSummary).toContain('<Link className="link" href={`/books/sales?from=${year}-01-01&to=${year}-12-31`}>{formatPeso(sheet.yearTotal)}</Link>');
    expect(taxSalesSummary).toContain('<Link className="link" href={m.href}>{formatPeso(m.grossSales)}</Link>');
    expect(taxSalesSummary).toContain('<Link className="link" href={m.href}>Sales register</Link>');
    expect(taxSalesSummary).not.toContain("<Link href={m.href}>");
  });

  it("tax calendar: the mobile card worksheet link carries .link", () => {
    expect(taxCalendar).toContain('<Link className="link" href={r.worksheetLink}>Open worksheet</Link>');
    expect(taxCalendar).not.toContain("<Link href={r.worksheetLink}>");
  });

  it("tax quarter filters: Apply is the blue primary; Export CSV and Print / PDF stay secondary", () => {
    expect(quarterFilters).toContain('<button className="btn" type="submit">');
    expect(quarterFilters).not.toContain('<button className="btn btn-secondary" type="submit">');
    expect(quarterFilters).toContain('<a className="btn btn-secondary" href={exportHref}>');
    expect(quarterFilters).toContain('<a className="btn btn-secondary" href={printHref} target="_blank" rel="noreferrer">');
  });
});
