import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { desktopCss } from "./desktop-css";
import {
  canShowHomeSales,
  formatSalesAxisPeso,
  isSalesEmpty,
  lastNMonthKeys,
  manilaDayOfMonth,
  manilaMonthKey,
  monthKeyLastDay,
  mtdVsSameDaysChip,
  niceSalesMax,
  owedOverdueChip,
  SALES_AXIS_EMPTY_MAX,
  salesAxisTicks,
  salesChartAxisTicks,
  salesChangeVsLastMonth,
  salesMonthLabel,
  salesMonthsRangeLabel,
  salesVsLastMonthCaption,
  sameDaysEndYmd,
  shiftMonthKey,
  topSalesCustomers,
  formatWholePeso,
  isConfirmedSalesOrderStatus,
  summarizeConfirmedSales,
  confirmedSalesTotalInWindow,
  unbilledConfirmedTotal,
  salesOrderCountLabel,
  salesYtdCaption,
  billedOfConfirmedSalesLabel,
  sumAmountsByMonthKey,
  salesChartSeriesMax,
} from "@/lib/home/sales";
import {
  HOME_RECENT_DESKTOP_ROWS,
  HOME_RECENT_PHONE_ROWS,
  canShowHomeActivity,
  filterHomeActivity,
  activityDetail,
} from "@/lib/home/activity";
import { newBillingHref, newQuoteHref, auditLogHref, salesOrdersHref } from "@/lib/home/hrefs";
import { roleFlags, can, type PermissionUser } from "@/lib/permissions";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeRecentActivity } from "@/components/home/HomeSections";

function user(roles: ("ADMIN" | "APPROVER" | "STAFF" | "VIEWER")[], costs = false): PermissionUser {
  return { ...roleFlags(roles), active: true, canSeeCosts: costs };
}

describe("home sales visibility", () => {
  it("shows Sales only with manage_billing (Admin / Approver)", () => {
    expect(canShowHomeSales(user(["ADMIN"]))).toBe(true);
    expect(canShowHomeSales(user(["APPROVER"]))).toBe(true);
    expect(canShowHomeSales(user(["STAFF"]))).toBe(false);
    expect(canShowHomeSales(user(["VIEWER"]))).toBe(false);
  });
});

describe("home header button permissions", () => {
  it("shows New quote with edit_data and New billing with manage_billing", () => {
    expect(can(user(["ADMIN"]), "edit_data")).toBe(true);
    expect(can(user(["STAFF"]), "edit_data")).toBe(true);
    expect(can(user(["VIEWER"]), "edit_data")).toBe(false);
    expect(can(user(["ADMIN"]), "manage_billing")).toBe(true);
    expect(can(user(["STAFF"]), "manage_billing")).toBe(false);
    expect(newQuoteHref()).toBe("/quotes/new");
    expect(newBillingHref()).toBe("/billing/billings/new");
    expect(auditLogHref()).toBe("/settings?tab=audit"); // S-84: audit log lives in Settings now

    const page = readFileSync(path.join(process.cwd(), "src/app/(app)/page.tsx"), "utf8");
    expect(page).toMatch(/newQuoteHref/);
    expect(page).toMatch(/newBillingHref/);
    expect(page).toMatch(/New quote/);
    expect(page).toMatch(/New billing/);
  });
});

describe("home sales month windows (Asia/Manila)", () => {
  it("builds the last 12 Manila months including the current month", () => {
    // 2026-10-31 15:30 UTC = Oct 31 23:30 PHT — still October.
    const keys = lastNMonthKeys(new Date("2026-10-31T15:30:00.000Z"), 12);
    expect(keys).toHaveLength(12);
    expect(keys[0]).toBe("2025-11");
    expect(keys[keys.length - 1]).toBe("2026-10");
    expect(manilaMonthKey(new Date("2026-10-31T15:30:00.000Z"))).toBe("2026-10");
  });

  it("rolls to the next Manila month after midnight PHT", () => {
    // 2026-10-31 16:00 UTC = Nov 1 00:00 PHT
    expect(manilaMonthKey(new Date("2026-10-31T16:00:00.000Z"))).toBe("2026-11");
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
  });

  it("shows the year on the label when the year changes", () => {
    expect(salesMonthLabel("2026-01", "2025-12")).toEqual({
      short: "Jan",
      showYear: true,
      year: 2026,
    });
    expect(salesMonthLabel("2026-02", "2026-01").showYear).toBe(false);
  });

  it("builds a Nov 2025 – Oct 2026 range label", () => {
    const months = lastNMonthKeys(new Date("2026-10-31T15:30:00.000Z"), 12).map((key) => ({
      key,
      shortLabel: salesMonthLabel(key, null).short,
    }));
    expect(salesMonthsRangeLabel(months)).toBe("Nov 2025 – Oct 2026");
  });
});

describe("home sales change vs last month (Up/Down/Same chip)", () => {
  it("returns an em dash when last month is 0 or data is missing", () => {
    expect(salesChangeVsLastMonth(100, 0)).toEqual({ label: "—", tone: "none" });
    expect(salesChangeVsLastMonth(0, 0)).toEqual({ label: "—", tone: "none" });
    expect(salesChangeVsLastMonth(100, Number.NaN)).toEqual({ label: "—", tone: "none" });
  });

  it("says Up N% when this month is higher", () => {
    expect(salesChangeVsLastMonth(188_000, 100_000)).toEqual({ label: "Up 88%", tone: "up" });
    expect(salesChangeVsLastMonth(150_000, 100_000)).toEqual({ label: "Up 50%", tone: "up" });
  });

  it("says Down N% when this month is lower", () => {
    expect(salesChangeVsLastMonth(88_000, 100_000)).toEqual({ label: "Down 12%", tone: "down" });
    expect(salesChangeVsLastMonth(50_000, 100_000)).toEqual({ label: "Down 50%", tone: "down" });
  });

  it("says Same when equal", () => {
    expect(salesChangeVsLastMonth(100_000, 100_000)).toEqual({ label: "Same", tone: "flat" });
  });

  it("names a sub-1% move instead of calling it Same (B25 fix round)", () => {
    expect(salesChangeVsLastMonth(10_050, 9_999).label).toBe("+₱51 · Up under 1%");
    expect(salesChangeVsLastMonth(9_948, 9_999).label).toBe("-₱51 · Down under 1%");
    expect(salesChangeVsLastMonth(5_000, 5_000).label).toBe("Same");
  });

  it("shows BOTH the peso change and the capped % when the prior period was under ₱10,000 (B25)", () => {
    // ₱9,999 → ₱50,000: +₱40,001 and Up 400% (400.04 floored).
    expect(salesChangeVsLastMonth(50_000, 9_999)).toEqual({ label: "+₱40,001 · Up 400%", tone: "up" });
    // ₱1 → ₱20,000: the % is astronomical, so it caps at 999%+; peso stays in full.
    expect(salesChangeVsLastMonth(20_000, 1)).toEqual({ label: "+₱19,999 · Up 999%+", tone: "up" });
    // Down under the cap, and equal under the threshold.
    expect(salesChangeVsLastMonth(5_000, 9_999)).toEqual({ label: "-₱4,999 · Down 49%", tone: "down" });
    expect(salesChangeVsLastMonth(5_000, 5_000)).toEqual({ label: "Same", tone: "flat" });
    // ₱10,000 exactly is NOT under the threshold: the plain % chip is unchanged.
    expect(salesChangeVsLastMonth(15_000, 10_000)).toEqual({ label: "Up 50%", tone: "up" });
  });

  it("hides the % chip when the absolute change is over 999%", () => {
    // ₱10,000 → ₱1,320,000 is Up 13100% (the original Home KPI blow-up).
    expect(salesChangeVsLastMonth(1_320_000, 10_000)).toEqual({ label: "—", tone: "none" });
    // Exactly 1000% also hides (|%| > 999).
    expect(salesChangeVsLastMonth(110_000, 10_000)).toEqual({ label: "—", tone: "none" });
  });

  it("still shows a normal Up/Down % when the prior is ≥ ₱10,000 and |%| ≤ 999", () => {
    expect(salesChangeVsLastMonth(15_000, 10_000)).toEqual({ label: "Up 50%", tone: "up" });
    expect(salesChangeVsLastMonth(5_000, 10_000)).toEqual({ label: "Down 50%", tone: "down" });
    expect(salesChangeVsLastMonth(109_900, 10_000)).toEqual({ label: "Up 999%", tone: "up" });
  });

  it("builds the vs caption for the KPI chip row", () => {
    expect(salesVsLastMonthCaption(145_000, "2026-09")).toBe("vs ₱145,000 in Sep");
    expect(salesVsLastMonthCaption("0.00", "2026-01")).toBe("vs ₱0 in Jan");
  });

  it("wires Up chip blue and Down chip grey in the Home sections", () => {
    const sections = readFileSync(path.join(process.cwd(), "src/components/home/HomeSections.tsx"), "utf8");
    const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(sections).toMatch(/home-chip-up/);
    expect(sections).toMatch(/home-chip-down/);
    expect(css).toMatch(/\.home-chip-up/);
    expect(css).toMatch(/\.home-chip-down/);
  });
});

describe("home MTD vs same days of last month (fixed clock)", () => {
  // 2026-11-15 04:00 UTC = Nov 15 12:00 PHT — mid-month fixed clock.
  const midMonth = new Date("2026-11-15T04:00:00.000Z");
  // 2026-10-31 16:00 UTC = Nov 1 00:00 PHT — day 1 of the month.
  const dayOne = new Date("2026-10-31T16:00:00.000Z");

  it("hides the chip entirely when both MTD and same-days prior are ₱0 (never Down 100%)", () => {
    expect(mtdVsSameDaysChip(0, 0, "2026-10", 15)).toBeNull();
    expect(mtdVsSameDaysChip("0.00", "0.00", "2026-10", 15)).toBeNull();
    expect(mtdVsSameDaysChip(0, 0, "2026-10", 1)).toBeNull();
  });

  it("shows Up N% with vs ₱X by prior day when MTD is higher", () => {
    const chip = mtdVsSameDaysChip(200_000, 100_000, "2026-10", manilaDayOfMonth(midMonth));
    expect(chip).not.toBeNull();
    expect(chip!.change).toEqual({ label: "Up 100%", tone: "up" });
    expect(chip!.vsCaption).toBe("vs ₱100,000 in the same days last month, by Oct 15");
  });

  it("shows Down N% with vs ₱X by prior day when MTD is lower", () => {
    const chip = mtdVsSameDaysChip(50_000, 100_000, "2026-10", manilaDayOfMonth(midMonth));
    expect(chip).not.toBeNull();
    expect(chip!.change).toEqual({ label: "Down 50%", tone: "down" });
    expect(chip!.vsCaption).toBe("vs ₱100,000 in the same days last month, by Oct 15");
  });

  it("on day 1 of the month compares against the 1st of last month only", () => {
    expect(manilaDayOfMonth(dayOne)).toBe(1);
    expect(manilaMonthKey(dayOne)).toBe("2026-11");
    expect(sameDaysEndYmd("2026-10", 1)).toBe("2026-10-01");
    const chip = mtdVsSameDaysChip(0, 0, "2026-10", manilaDayOfMonth(dayOne));
    expect(chip).toBeNull();
    const withPrior = mtdVsSameDaysChip(10_000, 0, "2026-10", 1);
    expect(withPrior).not.toBeNull();
    expect(withPrior!.vsCaption).toBe("no amount in the same days last month, by Oct 1");
    expect(withPrior!.change.tone).toBe("none"); // prior 0 → no % chip
  });

  it("zero prior renders an honest no-comparison caption, never vs ₱0 (findings 140, 230)", () => {
    const chip = mtdVsSameDaysChip(10_000, 0, "2026-10", 15);
    expect(chip).not.toBeNull();
    expect(chip!.vsCaption).toBe("no amount in the same days last month, by Oct 15");
    expect(chip!.vsCaption).not.toContain("vs ₱0");
    expect(chip!.change).toEqual({ label: "—", tone: "none" });
    const asString = mtdVsSameDaysChip("10000.00", "0.00", "2026-10", 15);
    expect(asString!.vsCaption).toBe("no amount in the same days last month, by Oct 15");
  });

  it("caps same-days end to the prior month’s last day (31 → Feb 28/29, Apr 30)", () => {
    expect(monthKeyLastDay("2026-02")).toBe(28);
    expect(monthKeyLastDay("2024-02")).toBe(29);
    expect(monthKeyLastDay("2026-04")).toBe(30);
    expect(monthKeyLastDay("2026-01")).toBe(31);

    expect(sameDaysEndYmd("2026-02", 31)).toBe("2026-02-28");
    expect(sameDaysEndYmd("2024-02", 31)).toBe("2024-02-29");
    expect(sameDaysEndYmd("2026-04", 31)).toBe("2026-04-30");
    expect(sameDaysEndYmd("2026-01", 31)).toBe("2026-01-31");

    // Day 31 of March → compare into Feb 2026 caps to Feb 28 in the chip caption.
    const chip = mtdVsSameDaysChip(100_000, 80_000, "2026-02", 31);
    expect(chip).not.toBeNull();
    expect(chip!.vsCaption).toBe("vs ₱80,000 in the same days last month, by Feb 28");
  });
});

describe("home sales chart partial current month", () => {
  it("marks the current-month point as partial (hollow + dashed + so far)", () => {
    const salesTs = readFileSync(path.join(process.cwd(), "src/lib/home/sales.ts"), "utf8");
    expect(salesTs).toMatch(/isPartial:\s*boolean/);

    const dataSrc = readFileSync(path.join(process.cwd(), "src/lib/home/sales-data.ts"), "utf8");
    expect(dataSrc).toMatch(/isPartial:\s*isCurrent/);

    const chartSrc = readFileSync(path.join(process.cwd(), "src/components/home/SalesChart.tsx"), "utf8");
    expect(chartSrc).toMatch(/data-partial=\{currentIsPartial \? "1"/);
    expect(chartSrc).toMatch(/home-sales-current-dot-partial/);
    expect(chartSrc).toMatch(/home-sales-line-partial/);
    expect(chartSrc).toMatch(/so far/);
    expect(chartSrc).toMatch(/buildSmoothSegment/);

    const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.home-sales-line-partial\s*\{[^}]*stroke-dasharray/s);
    expect(css).toMatch(/\.home-sales-current-dot-partial\s*\{[^}]*fill:\s*#fff/s);
    expect(css).toMatch(/\.home-sales-current-dot-partial\s*\{[^}]*stroke:\s*var\(--blue\)/s);
  });
});

describe("home owed overdue chip", () => {
  it("shows All overdue when every open billing is past due", () => {
    expect(owedOverdueChip(13, 13)).toEqual({ label: "All overdue", tone: "overdue" });
    expect(owedOverdueChip(5, 5)).toEqual({ label: "All overdue", tone: "overdue" });
  });

  it("shows N overdue when only some are past due", () => {
    expect(owedOverdueChip(3, 10)).toEqual({ label: "3 overdue", tone: "overdue" });
  });

  it("hides the chip when nothing is overdue", () => {
    expect(owedOverdueChip(0, 10)).toBeNull();
    expect(owedOverdueChip(0, 0)).toBeNull();
  });
});

describe("home sales nice Y max", () => {
  it("rounds just above the highest month to a clean value (274K → 300K)", () => {
    expect(niceSalesMax(274_000)).toBe(300_000);
    expect(niceSalesMax(274_000.5)).toBe(300_000);
    expect(niceSalesMax(300_000)).toBe(300_000);
  });

  it("handles zero / empty / non-finite with a sensible default (no NaN)", () => {
    expect(niceSalesMax(0)).toBe(SALES_AXIS_EMPTY_MAX);
    expect(niceSalesMax(-10)).toBe(SALES_AXIS_EMPTY_MAX);
    expect(niceSalesMax(Number.NaN)).toBe(SALES_AXIS_EMPTY_MAX);
    expect(niceSalesMax(Number.POSITIVE_INFINITY)).toBe(SALES_AXIS_EMPTY_MAX);
    expect(Number.isFinite(niceSalesMax(0))).toBe(true);
  });

  it("handles very small and very large values", () => {
    expect(niceSalesMax(1)).toBe(1);
    expect(niceSalesMax(50)).toBe(50);
    expect(niceSalesMax(51)).toBe(60);
    expect(niceSalesMax(999)).toBe(1_000);
    expect(niceSalesMax(1_200_000)).toBe(1_200_000);
    expect(niceSalesMax(1_250_000)).toBe(1_500_000);
    expect(niceSalesMax(9_900_000_000)).toBe(10_000_000_000);
  });

  it("builds three gridlines (⅓, ⅔, top) from the nice max", () => {
    expect(salesAxisTicks(274_000)).toEqual([100_000, 200_000, 300_000]);
    expect(salesAxisTicks(0)).toEqual([
      SALES_AXIS_EMPTY_MAX / 3,
      (2 * SALES_AXIS_EMPTY_MAX) / 3,
      SALES_AXIS_EMPTY_MAX,
    ]);
    // 800K is already nice; 800000 % 3 !== 0 so thirds are floats.
    expect(salesAxisTicks(800_000)).toEqual([800_000 / 3, (2 * 800_000) / 3, 800_000]);
  });
});

describe("home sales axis + empty", () => {
  it("formats grey axis labels like ₱500K / ₱1.0M / ₱274K", () => {
    expect(formatSalesAxisPeso(500_000)).toBe("₱500K");
    expect(formatSalesAxisPeso(1_000_000)).toBe("₱1.0M");
    expect(formatSalesAxisPeso(274_000)).toBe("₱274K");
  });

  it("treats all-zero months as empty (both Sales and Billed series)", () => {
    expect(isSalesEmpty([{ amount: "0.00" }, { amount: "0" }])).toBe(true);
    expect(isSalesEmpty([{ amount: "0.00" }, { amount: "1.00" }])).toBe(false);
    expect(isSalesEmpty([{ amount: "0.00", billedAmount: "0.00" }])).toBe(true);
    expect(isSalesEmpty([{ amount: "0.00", billedAmount: "5.00" }])).toBe(false);
  });

  it("empty state renders no axis amount labels (no ₱1K / ₱500 grid)", () => {
    const ticks = salesAxisTicks(0);
    expect(ticks.length).toBeGreaterThan(0);
    expect(salesChartAxisTicks(true, ticks)).toEqual([]);
    expect(salesChartAxisTicks(false, ticks)).toEqual(ticks);

    const chartSrc = readFileSync(path.join(process.cwd(), "src/components/home/SalesChart.tsx"), "utf8");
    const homeChartSrc = readFileSync(path.join(process.cwd(), "src/components/home/HomeSalesChart.tsx"), "utf8");
    const sections = readFileSync(path.join(process.cwd(), "src/components/home/HomeSections.tsx"), "utf8");
    expect(homeChartSrc).toMatch(/salesChartAxisTicks\(sales\.empty/);
    expect(homeChartSrc).toMatch(/empty=\{sales\.empty\}/);
    expect(chartSrc).toMatch(/showAxis/);
    expect(chartSrc).toMatch(/home-sales-line/);
    expect(sections).toMatch(/No sales yet/);
    expect(sections).toMatch(/Confirmed sales orders will show here\./);
    expect(sections).toMatch(/Go to Sales orders/);
  });
});

describe("home sales top customers", () => {
  it("returns top 3 by amount, name-stable on ties, and fewer when short", () => {
    const rows = [
      { customerId: "a", name: "Alpha", amount: "100.00" },
      { customerId: "b", name: "Beta", amount: "300.00" },
      { customerId: "c", name: "Charlie", amount: "300.00" },
      { customerId: "d", name: "Delta", amount: "50.00" },
    ];
    // 300 ties: Beta before Charlie by name; Alpha is 3rd.
    expect(topSalesCustomers(rows, 3).map((r) => r.name)).toEqual(["Beta", "Charlie", "Alpha"]);
    expect(topSalesCustomers(rows.slice(0, 2), 3)).toHaveLength(2);
    expect(topSalesCustomers([], 3)).toEqual([]);
  });
});

describe("home concept A layout wiring", () => {
  const root = process.cwd();
  const page = readFileSync(path.join(root, "src/app/(app)/page.tsx"), "utf8");
  const dash = readFileSync(path.join(root, "src/lib/home/dashboard.ts"), "utf8");
  const sections = readFileSync(path.join(root, "src/components/home/HomeSections.tsx"), "utf8");
  const css = desktopCss(readFileSync(path.join(root, "src/app/globals.css"), "utf8"));

  it("uses KPI cards + Sales line chart + Needs action; drops Money and Non-VAT sections", () => {
    expect(page).toMatch(/HomeKpiCards/);
    expect(page).toMatch(/HomeSalesSection/);
    expect(page).toMatch(/HomeNeedsAction/);
    expect(page).toMatch(/HomeTaxDeadline/);
    expect(page).toMatch(/HomeRecentActivity/);
    expect(page).not.toMatch(/HomeMoney/);
    expect(page).not.toMatch(/HomeNonVat/);
    expect(sections).not.toMatch(/export function HomeMoney/);
    expect(dash).not.toMatch(/moneyRow\("billedThisMonth"/);
    expect(sections).toMatch(/kpis\.billedThisMonth\.label/);
    expect(sections).toMatch(/kpis\.salesThisMonth\.label/);
    expect(sections).toMatch(/<h3>Sales<\/h3>/);
    expect(sections).toMatch(/Sales = orders confirmed\. Billed = invoices issued\./);
    expect(sections).toMatch(/Nothing needs action/);
    expect(sections).toMatch(/home-chip-overdue/);
    expect(css).toMatch(/#f8fafc/i);
    expect(css).toMatch(/#e5e7eb/i);
    expect(css).toMatch(/home-sales-line/);
  });

  it("keeps the Sales definitional caption visible on phone and KPI values fitting at 1024 (1361/1407)", () => {
    // 1361: the caption carries its own class so the phone block keeps it
    // visible while the range label above it stays hidden.
    expect(sections).toMatch(
      /home-sales-sub home-sales-def muted">\s*Sales = orders confirmed\. Billed = invoices issued\./,
    );
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-sales-def\s*\{[^}]*display:\s*block/,
    );
    // 1407: the two-column KPI switch extends over the 901-999 sliver, and
    // a 1000-1279 band shrinks the value size so 122-157px values fit.
    expect(css).toMatch(
      /@media \(max-width:\s*999px\)[\s\S]*?\.home-kps\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, 1fr\)/,
    );
    expect(css).toMatch(
      /@media \(min-width:\s*1000px\) and \(max-width:\s*1279px\)[\s\S]*?\.home-kps \.home-kv\s*\{[^}]*font-size:\s*15px/,
    );
    expect(css).toMatch(
      /@media \(min-width:\s*1000px\) and \(max-width:\s*1279px\)[\s\S]*?\.home-kps \.home-kp\s*\{[^}]*padding:\s*14px 10px/,
    );
  });

  it("keeps a compact Home: short labels, ~114px chart, 12px gaps, empty NA line", () => {
    expect(dash).toMatch(/Waiting for approval/);
    expect(dash).toMatch(/SOs needing a PO/);
    expect(dash).toMatch(/Withholding not set/);
    expect(dash).toMatch(/No payments yet/);
    expect(dash).not.toMatch(/Customers missing WHT type|No WHT type set/);
    expect(dash).not.toMatch(/No payments recorded in/);
    expect(dash).toMatch(/Billed \(\$\{mon\}\)/);
    expect(css).toMatch(/\.home-dashboard\s*\{[^}]*gap:\s*10px/s);
    expect(css).toMatch(/\.home-kp\s*\{[^}]*padding:\s*16px/s);
    expect(css).toMatch(/\.home-sales-svg\s*\{[^}]*height:\s*114px/s);
    expect(css).toMatch(/\.home-na-row\s*\{[^}]*min-height:\s*44px/s);
    expect(css).toMatch(/\.home-tax-full\s*\{[^}]*min-height:\s*0/s);
    const chartSrc = readFileSync(path.join(root, "src/components/home/SalesChart.tsx"), "utf8");
    expect(chartSrc).toMatch(/const VB_H = 114/);
    const hrefs = readFileSync(path.join(root, "src/lib/home/hrefs.ts"), "utf8");
    expect(hrefs).not.toMatch(/billedThisMonthHref/);
  });

  it("compacts Home on phone only (desktop markup/CSS base unchanged)", () => {
    // Phone-only hiding hooks in markup
    expect(sections).toMatch(/home-desktop-only/);
    expect(sections).toMatch(/home-phone-only/);
    expect(sections).toMatch(/home-ks-vs/);
    expect(sections).toMatch(/home-tax-strip/);
    expect(sections).toMatch(/home-ra-row-extra/);
    expect(sections).toMatch(/stripLabel/);
    // Recent: fetch HOME_RECENT_DESKTOP_ROWS; phone CSS hides .home-ra-row-extra
    expect(dash).toMatch(/listRecentHomeActivity\(HOME_RECENT_DESKTOP_ROWS/);
    // Phone media block: smaller cards (pad 10–12), 18px KPI, 13px titles, 40px taps, no Y-axis, 2 activity rows
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-dashboard\s+\.card\s*\{[^}]*padding:\s*0/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-kp\s*\{[^}]*padding:\s*10px\s+12px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-ct\s*\{[^}]*padding:\s*10px\s+12px\s+0/s);
    // Sales + Needs action match KPI 12px padding; chart has no empty band
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-sales\s*>\s*\.home-ct[\s\S]*padding:\s*12px\s+12px\s+0/s,
    );
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-na-card\s*>\s*\.home-ct[\s\S]*padding:\s*12px\s+12px\s+0/s,
    );
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-na\s*\{[^}]*padding:\s*0\s+12px\s+12px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-sales-chart\s*\{[^}]*margin:\s*0/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-ct\s+h3\s*\{[^}]*font-size:\s*13px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-kv\s*\{[^}]*font-size:\s*18px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-sales-svg\s*\{[^}]*height:\s*110px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-sales-yl\s*\{[^}]*display:\s*none/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-na-row\s*\{[^}]*min-height:\s*40px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-ra-row-extra\s*\{[^}]*display:\s*none/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-tax-strip[\s\S]*min-height:\s*48px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*border-radius:\s*10px/s);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*box-shadow:\s*0\s+1px\s+1px/s);
    expect(sections).toMatch(/phoneLimitLabel/);
    // Phone keeps the doc line (e.g. SO-2026-0001 · Sample Corp) with time on the same row
    expect(sections).toMatch(/home-ra-detail/);
    expect(sections).toMatch(/r\.detail/);
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-ra-detail\s*\{[^}]*text-overflow:\s*ellipsis/s,
    );
    expect(css).not.toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-ra-detail\s*\{[^}]*display:\s*none/s,
    );
    expect(page).toMatch(/home-page-header/);
  });

  it("fetches exactly HOME_RECENT_DESKTOP_ROWS; phone hides rows past HOME_RECENT_PHONE_ROWS", () => {
    expect(HOME_RECENT_DESKTOP_ROWS).toBe(3);
    expect(HOME_RECENT_PHONE_ROWS).toBe(2);
    expect(dash).toMatch(/listRecentHomeActivity\(HOME_RECENT_DESKTOP_ROWS/);
    expect(sections).toMatch(/HOME_RECENT_PHONE_ROWS/);
    expect(sections).toMatch(/i\s*>=\s*HOME_RECENT_PHONE_ROWS\s*\?\s*["'] home-ra-row-extra["']/);
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*\.home-ra-row-extra\s*\{[^}]*display:\s*none/s);
    // Desktop base must NOT hide .home-ra-row-extra
    const phoneBlock = css.split(/@media\s*\(\s*max-width:\s*640px\s*\)/)[0] ?? css;
    expect(phoneBlock).not.toMatch(/\.home-ra-row-extra\s*\{[^}]*display:\s*none/s);
  });

  it("shows exactly desktop/phone Recent row counts in markup classes", () => {
    const rows = Array.from({ length: HOME_RECENT_DESKTOP_ROWS }, (_, i) => ({
      id: `a${i}`,
      atLabel: "1:00 PM",
      summary: `Row ${i + 1}`,
      detail: `QT-2026-000${i}`,
      href: "/quotes",
      entityType: "Quote",
    }));
    const html = renderToStaticMarkup(
      HomeRecentActivity({ rows: rows as never, auditHref: "/audit" }),
    );
    const extras = (html.match(/home-ra-row-extra/g) || []).length;
    // Count row roots only (class contains home-ra-row, not merely as a substring of -extra alone).
    const all = (html.match(/class="home-ra-row(?: home-ra-row-extra)?"/g) || []).length;
    expect(all).toBe(HOME_RECENT_DESKTOP_ROWS);
    expect(extras).toBe(HOME_RECENT_DESKTOP_ROWS - HOME_RECENT_PHONE_ROWS);
    // Phone visible = total − extras; desktop visible = total (extras not CSS-hidden on desktop).
    expect(HOME_RECENT_DESKTOP_ROWS - extras).toBe(HOME_RECENT_PHONE_ROWS);
  });

  it("shows View all → Settings audit tab only when view_audit is allowed", () => {
    expect(can(user(["ADMIN"]), "view_audit")).toBe(true);
    expect(can(user(["APPROVER"]), "view_audit")).toBe(false);
    expect(can(user(["STAFF"]), "view_audit")).toBe(false);
    expect(can(user(["VIEWER"]), "view_audit")).toBe(false);
    expect(dash).toMatch(/can\(user,\s*["']view_audit["']\)/);
    expect(auditLogHref()).toBe("/settings?tab=audit"); // S-84: audit log lives in Settings now

    const sample = [
      {
        id: "x1",
        atLabel: "1:00 PM",
        summary: "Jerwin created a quote",
        detail: "QT-2026-0001",
        href: "/quotes/1",
        entityType: "Quote",
      },
    ];
    const withLink = renderToStaticMarkup(
      HomeRecentActivity({ rows: sample as never, auditHref: auditLogHref() }),
    );
    expect(withLink).toMatch(/>View all</);
    expect(withLink).toMatch(/href="\/settings\?tab=audit"/); // S-84

    const noLink = renderToStaticMarkup(
      HomeRecentActivity({ rows: sample as never, auditHref: null }),
    );
    expect(noLink).not.toMatch(/View all/);
    expect(noLink).not.toMatch(/href="\/audit"/);
  });

  it("prevents sideways overflow on narrow Home (min-width 0 + truncate)", () => {
    expect(css).toMatch(/\.home-dashboard\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.home-dashboard\s+\.card\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.home-bot\s*>\s*\.card[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.home-mid\s*>\s*\.card[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.home-tax-body\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.home-ra-summary\s*\{[^}]*text-overflow:\s*ellipsis/s);
    // Due date wraps fully (no money/date ellipsis); sideways overflow guarded by min-width 0 + shots.
    expect(css).toMatch(/\.home-tax-due\s*\{[^}]*white-space:\s*normal/s);
    expect(css).toMatch(/\.home-pipeline-row-caption\s*\{[^}]*white-space:\s*normal/s);
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-pipeline-phone\s*\{[^}]*align-items:\s*stretch/s,
    );
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)[\s\S]*\.home-pipeline-phone[\s\S]*margin-top:\s*0/s,
    );
    const shots = readFileSync(path.join(root, "scripts/home-a-shots.mjs"), "utf8");
    expect(shots).toMatch(/scrollWidth/);
    expect(shots).toMatch(/assertNoHorizontalScroll/);
  });

  it("keeps KPI cards equal height, left-aligned, and whole-peso amounts", () => {
    expect(css).toMatch(/\.home-kps\s*\{[^}]*align-items:\s*stretch/s);
    expect(css).toMatch(/\.home-kps\s*>\s*\.card[^}]*margin-top:\s*0/s);
    expect(css).toMatch(/\.home-kv(?:\.num)?\s*\{[^}]*text-align:\s*left/s);
    // B12: KPI peso values render through CountUpPeso, which formats with
    // formatPeso internally (the count-up wrapper replaced the direct calls).
    expect(sections).toMatch(/CountUpPeso amount=\{Number\(kpis\.billedThisMonth\.amount\)\}/);
    expect(sections).toMatch(/CountUpPeso amount=\{Number\(kpis\.owedByCustomers\.amount\)\}/);
    expect(sections).toMatch(/CountUpPeso amount=\{Number\(paid\.total\)\}/);
    expect(sections).toMatch(/CountUpPeso amount=\{Number\(kpis\.billedThisYear\.amount\)\}/);
    const countUpSrc = readFileSync(path.join(root, "src/components/home/CountUpPeso.tsx"), "utf8");
    expect(countUpSrc).toMatch(/formatPeso\(amount\)/);
    const chartSrc = readFileSync(path.join(root, "src/components/home/SalesChart.tsx"), "utf8");
    expect(chartSrc).toMatch(/formatPeso\(current\.month\.amount\)/);
    expect(chartSrc).toMatch(/formatPeso\(current\.month\.billedAmount/);
  });

  it("aligns mid/bot card rows at desktop and shortens the empty chart plot", () => {
    // Mid/bot use start so Needs action / tax do not stretch to the tall neighbor.
    expect(css).toMatch(/\.home-mid\s*\{[^}]*align-items:\s*start/s);
    expect(css).toMatch(/\.home-bot\s*\{[^}]*align-items:\s*start/s);
    expect(css).toMatch(/\.home-mid\s*>\s*\.card[^}]*margin-top:\s*0/s);
    expect(css).toMatch(/\.home-bot\s*>\s*\.card[^}]*margin-top:\s*0/s);
    expect(css).toMatch(/\.home-sales-chart\.is-empty\s+\.home-sales-svg[^}]*height:\s*28px/s);
    const chartSrc = readFileSync(path.join(root, "src/components/home/SalesChart.tsx"), "utf8");
    expect(chartSrc).toMatch(/VB_H_EMPTY/);
    const seed = readFileSync(path.join(root, "scripts/home-a-seed-shots.mjs"), "utf8");
    // Empty seed voids billings (fixture), not just parks invoice dates — so Owed is ₱0.
    expect(seed).toMatch(/EMPTY_VOID_REASON|emptyAllBillings/);
    expect(seed).toMatch(/status:\s*"VOID"/);
  });

  it("staff layout omits sales KPIs/chart and stays full-width without holes", () => {
    expect(page).toMatch(/is-staff/);
    expect(page).toMatch(/home-mid-full|is-staff/);
    expect(css).toMatch(/\.home-dashboard\.is-staff\s+\.home-mid/);
  });
});

describe("home activity cost filter", () => {
  it("hides supplier docs without cost access", () => {
    expect(canShowHomeActivity("PurchaseOrder", false)).toBe(false);
    expect(canShowHomeActivity("ReceivingReport", false)).toBe(false);
    expect(canShowHomeActivity("SupplierBill", false)).toBe(false);
    expect(canShowHomeActivity("Quote", false)).toBe(true);
    expect(canShowHomeActivity("Billing", false)).toBe(true);
    expect(canShowHomeActivity("PurchaseOrder", true)).toBe(true);
  });

  it("filters a mixed activity list down to non-cost rows", () => {
    const rows = [
      { id: "1", entityType: "Quote", summary: "a", detail: null, href: null, entityId: "q", at: new Date(), atLabel: "" },
      { id: "2", entityType: "PurchaseOrder", summary: "b", detail: null, href: null, entityId: "p", at: new Date(), atLabel: "" },
      { id: "3", entityType: "Billing", summary: "c", detail: null, href: null, entityId: "b", at: new Date(), atLabel: "" },
    ];
    expect(filterHomeActivity(rows, false).map((r) => r.entityType)).toEqual(["Quote", "Billing"]);
    expect(filterHomeActivity(rows, true)).toHaveLength(3);
    expect(activityDetail("SO-0007", "Sample Corp")).toBe("SO-0007 · Sample Corp");
  });
});

describe("home sales — confirmed sales orders (SO-based)", () => {
  it("counts OPEN and CLOSED as confirmed; VOID never counts", () => {
    expect(isConfirmedSalesOrderStatus("OPEN")).toBe(true);
    expect(isConfirmedSalesOrderStatus("CLOSED")).toBe(true);
    expect(isConfirmedSalesOrderStatus("VOID")).toBe(false);
  });

  it("links the Sales section to the Sales Orders list", () => {
    expect(salesOrdersHref()).toBe("/sales-orders");
  });

  it("buckets SO gross totals by SO-date month, with a prior-month same-days slice", () => {
    const rows = [
      { ymd: "2026-11-05", amount: "100000.00", customerId: "a", customerName: "Alpha" },
      { ymd: "2026-11-20", amount: "50000.00", customerId: "b", customerName: "Beta" },
      { ymd: "2026-10-03", amount: "20000.00", customerId: "a", customerName: "Alpha" },
      { ymd: "2026-10-25", amount: "99000.00", customerId: "a", customerName: "Alpha" },
      { ymd: "2025-12-31", amount: "777.00", customerId: "c", customerName: "Old Year" },
    ];
    const s = summarizeConfirmedSales(rows, {
      monthKeys: ["2026-10", "2026-11"],
      lastMonthKey: "2026-10",
      priorSameDaysEnd: "2026-10-20", // MTD day 20
      yearStartYmd: "2026-01-01",
      yearEndYmd: "2027-01-01",
    });
    expect(s.byMonth.get("2026-11")).toBe("150000.00");
    expect(s.byMonth.get("2026-10")).toBe("119000.00");
    // Same-days slice stops at Oct 20: the Oct 25 order is out.
    expect(s.lastMonthSameDays).toBe("20000.00");
    // Tax-year totals exclude the 2025 order.
    expect(s.thisYear).toBe("269000.00");
    const alpha = s.byCustomer.find((c) => c.customerId === "a");
    expect(alpha?.amount).toBe("219000.00");
    expect(s.byCustomer.find((c) => c.customerId === "c")).toBeUndefined();
  });

  it("unbilled remainder: per-order floor at zero, partial billings subtracted", () => {
    expect(
      unbilledConfirmedTotal([
        { contractPrice: "100000.00", billedAmounts: [] },
        { contractPrice: "80000.00", billedAmounts: ["30000.00", "10000.00"] },
        // Over-billed order floors at 0 — never negative, never offsets others.
        { contractPrice: "50000.00", billedAmounts: ["60000.00"] },
        { contractPrice: "25000.50", billedAmounts: ["25000.50"] },
      ]),
    ).toBe("140000.00");
    expect(unbilledConfirmedTotal([])).toBe("0.00");
  });

  it("formats whole pesos for the Billed (Year) sub-line", () => {
    expect(formatWholePeso("787130.00")).toBe("₱787,130");
    expect(formatWholePeso(0)).toBe("₱0");
  });

  it("dashboard wires Sales first with its hint, and the unbilled sub-line on Billed (Year)", () => {
    const dash = readFileSync(path.join(process.cwd(), "src/lib/home/dashboard.ts"), "utf8");
    const sections = readFileSync(
      path.join(process.cwd(), "src/components/home/HomeSections.tsx"),
      "utf8",
    );
    expect(dash).toMatch(/salesThisMonth/);
    expect(dash).toMatch(/Confirmed sales orders this month\./);
    expect(dash).toMatch(/in confirmed orders not yet billed/);
    expect(dash).toMatch(/label: "Owed by customers"/);
    expect(dash).toMatch(/billedOfConfirmedSalesLabel/);
    // The Billed (Year) percent compares against the tax-year Sales total,
    // never the calendar-year one — the two windows must not mix.
    expect(dash).toMatch(
      /billedOfConfirmedSalesLabel\(sales\.billedThisYear, sales\.salesYtdTaxYear\)/,
    );
    expect(dash).toMatch(/salesYtdCaption/);
    expect(dash).toMatch(/salesOrderCountLabel/);
    // Sales card renders before the Billed card.
    expect(sections.indexOf("kpis.salesThisMonth.label")).toBeLessThan(
      sections.indexOf("kpis.billedThisMonth.label"),
    );
    expect(sections).toMatch(/orderCountLabel/);
    expect(sections).toMatch(/ytdLabel/);
    expect(sections).toMatch(/ofSalesLabel/);
    // Billed (Year) amount comes from the billing figures, not the SO totals.
    expect(dash).toMatch(/amount: sales\.billedThisYear/);
    expect(dash).toMatch(/amount: sales\.billedThisMonth/);
  });

  it("YTD caption formats confirmed SO tax-year total", () => {
    expect(salesYtdCaption("269000.00")).toBe("₱269,000 this year");
    expect(salesYtdCaption(0)).toBe("₱0 this year");
    // Same window as summarizeConfirmedSales.thisYear (fixture above: ₱269,000).
    const rows = [
      { ymd: "2026-11-05", amount: "100000.00", customerId: "a", customerName: "Alpha" },
      { ymd: "2026-11-20", amount: "50000.00", customerId: "b", customerName: "Beta" },
      { ymd: "2026-10-03", amount: "20000.00", customerId: "a", customerName: "Alpha" },
      { ymd: "2026-10-25", amount: "99000.00", customerId: "a", customerName: "Alpha" },
      { ymd: "2025-12-31", amount: "777.00", customerId: "c", customerName: "Old Year" },
    ];
    const s = summarizeConfirmedSales(rows, {
      monthKeys: ["2026-10", "2026-11"],
      lastMonthKey: "2026-10",
      priorSameDaysEnd: "2026-10-20",
      yearStartYmd: "2026-01-01",
      yearEndYmd: "2027-01-01",
    });
    expect(salesYtdCaption(s.thisYear)).toBe("₱269,000 this year");
  });

  it("order count label: 1 order / N orders", () => {
    expect(salesOrderCountLabel(0)).toBe("0 orders");
    expect(salesOrderCountLabel(1)).toBe("1 order");
    expect(salesOrderCountLabel(12)).toBe("12 orders");
  });

  it("billed % of confirmed SO YTD — guards Y = 0", () => {
    expect(billedOfConfirmedSalesLabel("50000.00", "200000.00")).toBe(
      "₱50,000 of ₱200,000 billed (25%)",
    );
    expect(billedOfConfirmedSalesLabel("0.00", "100000.00")).toBe(
      "₱0 of ₱100,000 billed (0%)",
    );
    // Y = 0: never divide; report 0%.
    expect(billedOfConfirmedSalesLabel("0.00", "0.00")).toBe("₱0 of ₱0 billed (0%)");
    expect(billedOfConfirmedSalesLabel("100.00", "0")).toBe("₱100 of ₱0 billed (0%)");
    // Floor toward zero (e.g. 99/200 → 49%).
    expect(billedOfConfirmedSalesLabel("99.00", "200.00")).toBe(
      "₱99 of ₱200 billed (49%)",
    );
  });

  it("confirmed sales total in one YMD window — bounds are [start, end)", () => {
    const rows = [
      { ymd: "2024-12-31", amount: "700.00" }, // before the window
      { ymd: "2025-01-01", amount: "100.00" }, // first day counts
      { ymd: "2025-06-15", amount: "250.50" },
      { ymd: "2025-12-31", amount: "49.50" }, // last day counts
      { ymd: "2026-01-01", amount: "900.00" }, // end is exclusive
    ];
    expect(confirmedSalesTotalInWindow(rows, "2025-01-01", "2026-01-01")).toBe("400.00");
    expect(confirmedSalesTotalInWindow([], "2025-01-01", "2026-01-01")).toBe("0.00");
  });

  it("chart series: billed buckets by Manila month; axis max uses both lines", () => {
    const billed = sumAmountsByMonthKey(
      [
        { ymd: "2026-10-05", amount: "1000.00" },
        { ymd: "2026-10-20", amount: "500.00" },
        { ymd: "2026-11-01", amount: "2000.00" },
        { ymd: "2026-09-15", amount: "999.00" }, // outside requested keys
      ],
      ["2026-10", "2026-11"],
    );
    expect(billed.get("2026-10")).toBe("1500.00");
    expect(billed.get("2026-11")).toBe("2000.00");
    expect(billed.has("2026-09")).toBe(false);

    const months = [
      { amount: "100000.00", billedAmount: "1500.00" },
      { amount: "50000.00", billedAmount: "200000.00" },
      { amount: "0.00", billedAmount: "0.00" },
    ];
    expect(salesChartSeriesMax(months)).toBe(200000);
    expect(salesChartSeriesMax([{ amount: "0.00", billedAmount: "0.00" }])).toBe(0);

    const chartSrc = readFileSync(path.join(process.cwd(), "src/components/home/SalesChart.tsx"), "utf8");
    expect(chartSrc).toMatch(/home-sales-line-billed/);
    expect(chartSrc).toMatch(/home-sales-legend/);
    expect(chartSrc).toMatch(/Sales and billed for the last 12 months/);
  });
});
