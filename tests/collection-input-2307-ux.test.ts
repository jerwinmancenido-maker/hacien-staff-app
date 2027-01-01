// Dec 21 usage report — Record Collection bug + UX items.
//
// 1. "Amount received" crashed the page on any decimal point: the form fed
//    half-typed text ("90364.") into the strict parser during render. These
//    tests mount CollectionForm with the crashing text (component-level,
//    same renderToStaticMarkup pattern as collection-withholding-warning)
//    and pin the tolerant input helpers + the strict submit validation.
// 2. BIR 2307 period + Received in one pass: form fields, schema validation
//    and parsed result.
// 4. Duplicate customer warning learns acronyms (TESDA vs the spelled-out
//    authority name).
// 3 (post-posted attachments) is pinned by source/wiring assertions plus the
// service's permission gate (DB-backed tests cover the write in
// tests/db when the MySQL suite runs).

import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollectionForm, type OpenBillingRow } from "@/components/billing/CollectionForm";
import {
  MONEY_INPUT_HINT,
  isCompleteMoneyInput,
  moneyInputError,
  safeMoneyInput,
} from "@/lib/billing/money-input";
import { deductionsError } from "@/lib/billing/deductions";
import { parseCollectionForm } from "@/lib/validation/billing";
import { isNearName, nameAcronym } from "@/lib/duplicates";
import type { FormState } from "@/lib/validation/forms";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");
const action = async (): Promise<FormState> => ({});

function billing(over: Partial<OpenBillingRow> = {}): OpenBillingRow {
  return {
    id: "b-1",
    invoiceNo: 4,
    number: "BL-2026-0004",
    dueDate: "2026-12-15",
    amount: "90364.80",
    balance: "90364.80",
    defaultRate: "0.0500",
    defaultAtc: "WI640",
    defaultCodes: [{ rate: "0.0500", atcCode: "WI640", amount: "" }],
    ...over,
  };
}

function renderForm(amountReceived: string, openBillings: OpenBillingRow[] = [billing()]): string {
  return renderToStaticMarkup(
    createElement(CollectionForm, {
      action,
      customerId: "cust-1",
      customerName: "TESDA",
      defaults: { date: "2026-12-21", amountReceived, method: "CASH", receiptNo: "" },
      openBillings,
      canEdit: true,
      canOverrideRates: false,
      atcOptions: [],
    }),
  );
}

describe("money input helpers — tolerant while typing, strict on submit", () => {
  it("accepts complete two-decimal amounts verbatim", () => {
    for (const raw of ["90364.80", "90364.8", "90364", "0.01", "100.5"]) {
      expect(isCompleteMoneyInput(raw), raw).toBe(true);
      expect(moneyInputError(raw), raw).toBeNull();
      expect(safeMoneyInput(raw), raw).toBe(raw);
    }
  });

  it("never throws on half-typed / pasted / pasted-with-symbol text", () => {
    for (const raw of [
      "90364.",
      ".",
      ".5",
      "₱90,364.80",
      "P90,364.80",
      "90364,80",
      "90364.805",
      "abc",
      "-5",
      "90 364.80",
    ]) {
      expect(() => moneyInputError(raw), raw).not.toThrow();
      expect(() => safeMoneyInput(raw), raw).not.toThrow();
      expect(isCompleteMoneyInput(raw), raw).toBe(false);
      expect(moneyInputError(raw), raw).toBe(MONEY_INPUT_HINT);
      expect(safeMoneyInput(raw), raw).toMatch(/^\d+(\.\d{1,2})?$/);
    }
  });

  it("a trailing dot becomes the whole-peso prefix for live math, never a crash", () => {
    expect(safeMoneyInput("90364.")).toBe("90364");
  });

  it("zero gets its own inline message", () => {
    expect(moneyInputError("0")).toBe("Enter an amount greater than 0.");
    expect(moneyInputError("0.00")).toBe("Enter an amount greater than 0.");
    expect(moneyInputError("0.00", { allowZero: true })).toBeNull();
  });

  it("deductionsError returns a plain message instead of throwing on bad amount text", () => {
    for (const bad of ["90364.", "₱90,364.80", "90364,80", "abc", ".", "10.005"]) {
      let msg: string | null = null;
      expect(() => {
        msg = deductionsError([], { amountReceived: bad, applied: "0.00", withholding: "0.00" });
      }, bad).not.toThrow();
      expect(msg, bad).toMatch(/2 decimals/);
    }
  });
});

describe("CollectionForm mounts the crashing decimals without throwing (component-level)", () => {
  it("renders with the raw amount text at every keystroke of 90364.80", () => {
    for (const typed of ["9", "90", "903", "9036", "90364", "90364.", "90364.8", "90364.80"]) {
      expect(() => renderForm(typed), typed).not.toThrow();
    }
  });

  it("does not throw on '.', peso-sign paste, comma decimal or text; shows the inline message", () => {
    for (const raw of [".", "90364.", "₱90,364.80", "90364,80", "90364.805", "abc", "0"]) {
      const html = renderForm(raw);
      expect(html, raw).toContain("Amount received");
      // The raw text is preserved in the input so the user can fix it.
      expect(html, raw).toContain(`value="${raw.replace(/"/g, "&quot;")}"`);
      // Inline error is rendered (peso sign / comma / >2dp / text / zero).
      expect(html, raw).toMatch(/<div class="error" role="alert">/);
    }
  });

  it("preserves the exact 90364.80 text and renders no inline error for it", () => {
    const html = renderForm("90364.80");
    expect(html).toContain('name="amountReceived"');
    expect(html).toContain('value="90364.80"');
    // No amount-field error and no deductions error (single blank deduction row).
    expect(html).not.toContain(MONEY_INPUT_HINT);
    expect(html).not.toContain("Enter an amount greater than 0.");
    // The Record collection button is not disabled by the amount text.
    expect(html).toMatch(/<button class="btn" type="submit">/);
  });

  it("a trailing dot shows the inline hint and blocks submit through the existing dedError surface", () => {
    const html = renderForm("90364.");
    expect(html).toContain(MONEY_INPUT_HINT);
    expect(html).toMatch(/<button class="btn" type="submit" disabled=""/);
  });

  it("the form still submits the raw text; strict validation runs on submit", () => {
    const form = new FormData();
    form.set("customerId", "cust-1");
    form.set("date", "2026-12-21");
    form.set("method", "CASH");
    form.set("amountReceived", "90364.80");
    form.set("allocBillingId", "b-1");
    form.set("allocCash", "90364.80");
    form.set("allocWithholding", "0");
    const ok = parseCollectionForm(form);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.data.amountReceived).toBe("90364.80");

    form.set("amountReceived", "90364.");
    const bad = parseCollectionForm(form);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors.amountReceived).toMatch(/up to 2 decimals/);

    for (const raw of ["₱90,364.80", "90364,80", "90364.805", "abc"]) {
      form.set("amountReceived", raw);
      const rejected = parseCollectionForm(form);
      expect(rejected.ok, raw).toBe(false);
      if (!rejected.ok) expect(rejected.fieldErrors.amountReceived, raw).toBeDefined();
    }
    // Zero passes the shape regex but the form flags it inline and the
    // service refuses "Amount received must be greater than 0." on save.
    form.set("amountReceived", "0");
    expect(parseCollectionForm(form).ok).toBe(true);
    expect(moneyInputError("0")).toBe("Enter an amount greater than 0.");
  });

  it("source never passes raw amount or deduction text straight to the strict helpers", () => {
    const src = read("src/components/billing/CollectionForm.tsx");
    expect(src).toContain("moneyInputError(amount)");
    expect(src).toContain("safeMoneyInput(amount)");
    expect(src).toContain("amountReceived: amountSafe");
    expect(src).toContain("isCompleteMoneyInput(r.amount)");
    expect(src).not.toContain("amountReceived: amount || \"0\"");
  });
});

describe("BIR 2307 period + Received in Record Collection", () => {
  it("renders period and received fields when the collection carries 2307 lines", () => {
    const with2307 = billing({ defaultCodes: [{ rate: "0.0500", atcCode: "WI640", amount: "4518.24" }] });
    const html = renderForm("90364.80", [with2307]);
    expect(html).toContain('name="w2307PeriodFrom"');
    expect(html).toContain('name="w2307PeriodTo"');
    expect(html).toContain('name="w2307Received"');
    expect(html).toContain("BIR 2307 certificate");
  });

  it("hides the 2307 block when there are no 2307 lines", () => {
    const html = renderForm("90364.80", [billing()]);
    expect(html).not.toContain('name="w2307PeriodFrom"');
  });

  function form(extra: Record<string, string> = {}) {
    const f = new FormData();
    f.set("customerId", "cust-1");
    f.set("date", "2026-12-21");
    f.set("method", "CASH");
    f.set("amountReceived", "10000.00");
    f.append("allocBillingId", "b-1");
    f.append("allocCash", "9400.00");
    f.append("allocWithholding", "600.00");
    f.append("allocRate", "0.05");
    f.append("allocAtc", "WI640");
    f.append("allocCodeBillingId", "b-1");
    f.append("allocCodeRate", "0.05");
    f.append("allocCodeAtc", "WI640");
    f.append("allocCodeAmount", "600.00");
    for (const [k, v] of Object.entries(extra)) f.set(k, v);
    return f;
  }

  it("parses a full quarter period + received date + toggle in one pass", () => {
    const parsed = parseCollectionForm(
      form({
        w2307PeriodFrom: "2026-10-01",
        w2307PeriodTo: "2026-12-31",
        w2307Received: "1",
        w2307ReceivedAt: "2026-12-21",
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.w2307PeriodFrom?.toISOString().slice(0, 10)).toBe("2026-10-01");
      expect(parsed.data.w2307PeriodTo?.toISOString().slice(0, 10)).toBe("2026-12-31");
      expect(parsed.data.w2307Received).toBe(true);
      expect(parsed.data.w2307ReceivedAt?.toISOString().slice(0, 10)).toBe("2026-12-21");
    }
  });

  it("leaves the fields off safely for callers that do not send them (still PENDING)", () => {
    const parsed = parseCollectionForm(form());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.w2307PeriodFrom).toBeNull();
      expect(parsed.data.w2307PeriodTo).toBeNull();
      expect(parsed.data.w2307Received).toBe(false);
      expect(parsed.data.w2307ReceivedAt).toBeNull();
    }
  });

  it("rejects a one-sided period, reversed period, or received without a date", () => {
    const oneSided = parseCollectionForm(form({ w2307PeriodFrom: "2026-10-01" }));
    expect(oneSided.ok).toBe(false);
    if (!oneSided.ok) expect(Object.values(oneSided.fieldErrors).join(" ")).toMatch(/both the 2307 period/);

    const reversed = parseCollectionForm(form({ w2307PeriodFrom: "2026-12-31", w2307PeriodTo: "2026-10-01" }));
    expect(reversed.ok).toBe(false);
    if (!reversed.ok) expect(reversed.fieldErrors.w2307PeriodTo).toMatch(/can't be before/);

    const noDate = parseCollectionForm(form({ w2307Received: "1" }));
    expect(noDate.ok).toBe(false);
    if (!noDate.ok) expect(noDate.fieldErrors.w2307ReceivedAt).toMatch(/Pick the date/);
  });

  it("service wires period + received into the 2307 create/update and audits it", () => {
    const svc = read("src/lib/services/collections.ts");
    expect(svc).toContain("periodFrom: w2307PeriodFrom");
    expect(svc).toContain("periodTo: w2307PeriodTo");
    expect(svc).toContain("received: w2307Received");
    expect(svc).toContain("receivedAt: w2307ReceivedAt");
    expect(svc).toContain('status: args.received && args.receivedAt ? "RECEIVED" : "PENDING"');
    expect(svc).toContain("entityType: \"Withholding2307\"");
    const schema = read("prisma/schema.prisma");
    expect(schema).toContain("periodFrom   DateTime?");
    expect(schema).toContain("receivedAt   DateTime?");
  });

  it("the views expose the 2307 period and received state", () => {
    const views = read("src/lib/billing/views.ts");
    expect(views).toContain("periodFrom: ymd(w.periodFrom)");
    expect(views).toContain("periodTo: ymd(w.periodTo)");
  });
});

describe("duplicate customer names — acronym matches (TESDA case)", () => {
  it("flags 'TESDA RTC-NCR' against 'Technical Education And Skills Development Authority'", () => {
    expect(nameAcronym("Technical Education And Skills Development Authority")).toBe("tesda");
    expect(isNearName("TESDA RTC-NCR", "Technical Education And Skills Development Authority")).toBe(true);
    expect(isNearName("Technical Education And Skills Development Authority", "TESDA RTC-NCR")).toBe(true);
    expect(isNearName("TESDA", "Technical Education And Skills Development Authority")).toBe(true);
  });

  it("does not fire on unrelated names or short initials", () => {
    expect(isNearName("ABC", "Alpha Beta Company")).toBe(false);
    expect(isNearName("Metro Office Supplies", "Metro IT Parts")).toBe(false);
    expect(isNearName("Sunrise Trading", "Juan Dela Cruz Trading")).toBe(false);
  });
});

describe("attachments after a collection is posted (wiring + permission gate)", () => {
  it("service adds attachments without touching the ledger and audits the batch", () => {
    const svc = read("src/lib/services/collections.ts");
    expect(svc).toContain("export async function addCollectionAttachments");
    expect(svc).toContain("assertCan(actor, \"record_billing\")");
    expect(svc).toContain("A void collection can't take new attachments");
    expect(svc).toContain("createAttachments(tx, uploads, { collectionId: id }, actor.id)");
    expect(svc).toContain("attachmentsAdded: uploads.map((u) => u.fileName)");
  });

  it("action, page and upload form are wired", () => {
    const actions = read("src/app/(app)/billing/actions.ts");
    expect(actions).toContain("export async function addCollectionAttachmentsAction");
    expect(actions).toContain("requireActionPermission(\"record_billing\")");
    const page = read("src/app/(app)/billing/collections/[id]/page.tsx");
    expect(page).toContain("CollectionAttachmentForm");
    expect(page).toContain("addCollectionAttachmentsAction.bind(null, id)");
    expect(page).toContain("a.uploadedBy");
    const form = read("src/components/billing/CollectionAttachmentForm.tsx");
    expect(form).toContain('name="files"');
    expect(form).toContain("clientUploadSizeError");
  });

  it("collection views expose uploader, time and size for the attachment list", () => {
    const views = read("src/lib/billing/views.ts");
    expect(views).toContain("uploadedBy: { select: { name: true } }");
    expect(views).toContain("uploadedBy: a.uploadedBy.name");
    expect(views).toContain("createdAt: a.createdAt");
  });
});

describe("RFQ alongside Buyer PO — wiring", () => {
  it("billing and sales-order views/prints read the quote's RFQ/customer ref", () => {
    const bviews = read("src/lib/billing/views.ts");
    expect(bviews).toContain("buyerPoNo: true");
    expect(bviews).toContain("quote: { select: { number: true, buyerPoNo: true } }");
    const billingDetail = read("src/app/(app)/billing/billings/[id]/page.tsx");
    expect(billingDetail).toContain("<dt>Buyer PO no.</dt>");
    expect(billingDetail).toContain("<dt>RFQ no.</dt>");
    const billingList = read("src/app/(app)/billing/billings/page.tsx");
    expect(billingList).toContain("Buyer PO / RFQ");
    expect(billingList).toContain("RFQ {r.salesOrder.quote.buyerPoNo.trim()}");
    const qviews = read("src/lib/quotes/views.ts");
    expect(qviews).toContain("rfqNo: raw.quote?.buyerPoNo ?? null");
    expect(qviews).toContain("rfqNo: r.quote?.buyerPoNo ?? null");
    const soDetail = read("src/app/(app)/sales-orders/[id]/page.tsx");
    expect(soDetail).toContain("<dt>RFQ no.</dt>");
    const soList = read("src/app/(app)/sales-orders/page.tsx");
    expect(soList).toContain("Buyer PO / RFQ");
    expect(soList).toContain("RFQ {o.rfqNo}");
    const printViews = read("src/lib/print/views.ts");
    expect(printViews).toContain('label: "RFQ no."');
  });

  it("schema check: no dedicated RFQ field exists; quote.buyerPoNo is the source", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).toContain("// Customer PO / RFQ number; prints when set.");
    expect(schema).toContain("buyerPoNo         String?          @db.VarChar(64)");
  });
});
