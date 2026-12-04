import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readableDiffValue } from "@/components/DiffView";
import { ApplyCreditForm, formatApplyCreditAmount } from "@/components/billing/ApplyCreditForm";

describe("breadcrumb labels", () => {
  it("ends the trail at the section name for a record id with no supplied label (finding 1113)", async () => {
    const { breadcrumbLabelsForPath } = await import("@/components/Sidebar");
    expect(breadcrumbLabelsForPath("/quotes/cmwl1hxt000073ytuboqn00gz")).toEqual(["Quotes"]);
    expect(breadcrumbLabelsForPath("/customers/cmwl1ea7d00003ytuknnigyx1/edit")).toEqual(["Customers", "Edit"]);
    expect(breadcrumbLabelsForPath("/quotes")).toEqual(["Quotes"]);
  });

  it("shows the record's own label when the page supplies one (finding 1113)", async () => {
    const { breadcrumbLabelsForPath } = await import("@/components/Sidebar");
    expect(breadcrumbLabelsForPath("/quotes/cmwl1hxt000073ytuboqn00gz", "QT-2026-0038")).toEqual(["Quotes", "QT-2026-0038"]);
    expect(breadcrumbLabelsForPath("/customers/cmwl1ea7d00003ytuknnigyx1", "Juan Dela Cruz")).toEqual(["Customers", "Juan Dela Cruz"]);
  });

  it("ends the trail at the section name for a bad record URL with no supplied label (finding 1289)", async () => {
    const { breadcrumbLabelsForPath } = await import("@/components/Sidebar");
    expect(breadcrumbLabelsForPath("/quotes/abc")).toEqual(["Quotes"]);
    expect(breadcrumbLabelsForPath("/sales-orders/does-not-exist")).toEqual(["Sales Orders"]);
    expect(breadcrumbLabelsForPath("/billing/billings/123")).toEqual(["Billing & Collections", "Billings"]);
  });
});

describe("settings change log values", () => {
  it("renders a banks list in plain words, never [object Object]", () => {
    const out = readableDiffValue([
      { bankName: "Union Bank of the Philippines", accountName: "HACIEN INFORMATION TECHNOLOGY SOLUTIONS", accountLast4: "1177", printFullAccountNumber: false },
    ]);
    expect(out).toContain("Union Bank of the Philippines");
    expect(out).toContain("1177");
    expect(out).not.toContain("[object Object]");
  });
});

describe("ApplyCreditForm settled billing", () => {
  it("shows nothing on a paid billing even when the customer has no credit", () => {
    const html = renderToStaticMarkup(
      createElement(ApplyCreditForm, {
        customerId: "cust-1",
        availableCredit: "0.00",
        lockedBillingId: "bill-1",
        billings: [{ id: "bill-1", label: "Booklet #9", balance: "0.00" }],
      }),
    );
    expect(html).not.toContain("No customer credit to apply");
    expect(html).not.toContain("No open billing balance");
  });

  it("keeps the no-credit hint on an open billing", () => {
    const html = renderToStaticMarkup(
      createElement(ApplyCreditForm, {
        customerId: "cust-1",
        availableCredit: "0.00",
        lockedBillingId: "bill-1",
        billings: [{ id: "bill-1", label: "Booklet #9", balance: "500.00" }],
      }),
    );
    expect(html).toContain("No customer credit to apply");
  });
});

describe("ApplyCreditForm confirm dialog amounts (finding 1665)", () => {
  // The dialog only renders after a client-side submit click, so it cannot be
  // reached by the SSR renders above; pin the source instead (same pattern as
  // tests/design-danger-retoken.test.ts): every amount in the confirm body
  // must pass through formatPeso, the formatter the form behind it uses.
  const src = readFileSync(join(process.cwd(), "src/components/billing/ApplyCreditForm.tsx"), "utf8");
  const line = src.split("\n").find((l) => l.includes("const confirmBody")) ?? "";

  it("formats all three dialog amounts with formatPeso", () => {
    expect(line).toContain("formatApplyCreditAmount(amount)");
    expect(line).toContain("formatPeso(availableCredit)");
    expect(line).toContain("formatPeso(selectedBalance)");
  });

  it("interpolates no raw peso amount into the dialog", () => {
    expect(line).not.toContain("₱${");
    expect(src).not.toContain("₱${");
  });
});

describe("ApplyCreditForm confirm amount rendering (finding 1665, behavioural)", () => {
  it("formats a comma-formatted amount instead of rendering ₱NaN", () => {
    expect(formatApplyCreditAmount("5,450.00")).toBe("₱5,450.00");
  });

  it("formats a plain decimal amount", () => {
    expect(formatApplyCreditAmount("5450.00")).toBe("₱5,450.00");
  });

  it("renders an empty amount as ₱0.00", () => {
    expect(formatApplyCreditAmount("")).toBe("₱0.00");
  });

  it("never renders ₱NaN for non-numeric text — echoes the typed text", () => {
    expect(formatApplyCreditAmount("abc")).toBe("abc");
    expect(formatApplyCreditAmount("abc")).not.toContain("NaN");
  });
});
