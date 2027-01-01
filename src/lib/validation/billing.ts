import { z } from "zod";
import { blockedPaymentTermsMessage } from "../print/terms-block";

const moneyStr = z
  .string()
  .trim()
  .regex(/^\d{1,13}(\.\d{1,2})?$/, "Enter an amount with up to 2 decimals.");

const optionalMoney = z
  .string()
  .trim()
  .transform((v) => (v === "" ? "0" : v))
  .pipe(moneyStr);

const ymd = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.")
  .transform((s) => new Date(`${s}T00:00:00.000Z`));

/** Optional date field: blank/undefined → null, else a YYYY-MM-DD date. */
const optionalYmdOrNull = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null))
  .pipe(z.union([ymd, z.null()]));

export const COLLECTION_METHODS = ["CASH", "CHECK", "BANK_TRANSFER", "GCASH"] as const;
export type CollectionMethodInput = (typeof COLLECTION_METHODS)[number];

export const COLLECTION_METHOD_LABELS: Record<CollectionMethodInput, string> = {
  CASH: "Cash",
  CHECK: "Check",
  BANK_TRANSFER: "Bank transfer",
  GCASH: "GCash",
};

export const billingInputSchema = z.object({
  salesOrderId: z.string().min(1, "Sales order is required."),
  amount: moneyStr,
  invoiceNo: z.coerce.number().int("Enter a whole number.").min(1, "Enter a booklet invoice number."),
  invoiceDate: ymd,
  dueDate: ymd,
  // Billing notes print on the document — same save-layer guard as the
  // quote/SO notes (lawyer ruling 2026-11-23): payment-term phrases are
  // refused at save; the printed Terms of Sale is the single source.
  notes: z
    .string()
    .trim()
    .max(5000)
    .superRefine((v, ctx) => {
      const message = blockedPaymentTermsMessage(v);
      if (message) ctx.addIssue({ code: "custom", message });
    })
    .transform((v) => v || null),
});

export type BillingInput = z.infer<typeof billingInputSchema>;

/** One ATC code amount on a collection allocation (2307 line). */
export const withholdingCodeRowSchema = z.object({
  rate: z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,4})?$/, "Enter a rate fraction like 0.0100.")
    .transform((v) => Number(v).toFixed(4)),
  atcCode: z
    .string()
    .trim()
    .max(20)
    .transform((v) => (v ? v.toUpperCase() : null))
    .nullable(),
  amount: moneyStr,
});

export type WithholdingCodeRowInput = z.infer<typeof withholdingCodeRowSchema>;

export const allocationRowSchema = z.object({
  billingId: z.string().min(1),
  cashApplied: optionalMoney,
  withholdingApplied: optionalMoney,
  /** Optional override; blank = use SO / rate table default. */
  withholdingRate: z
    .string()
    .trim()
    .transform((v) => v || null)
    .nullable()
    .optional(),
  atcCode: z
    .string()
    .trim()
    .max(20)
    .transform((v) => v || null)
    .nullable()
    .optional(),
  /** Per-ATC 2307 lines. When set, amounts should sum to withholdingApplied. */
  codes: z.array(withholdingCodeRowSchema).optional(),
});

/**
 * One expense-posting deduction row (ERP payment-entry model): FEE is
 * the channel's charge; OTHER is any other kept amount and needs a
 * label. cashAffecting defaults true; a settlement-only OTHER row
 * settles the billing with no expense and no account movement.
 * Withholding is never a row here — it rides the allocations.
 */
export const collectionDeductionRowSchema = z.object({
  kind: z.enum(["FEE", "OTHER"]),
  label: z
    .string()
    .trim()
    .max(120)
    .transform((v) => v || null)
    .nullable()
    .optional(),
  amount: moneyStr,
  cashAffecting: z.boolean().optional(),
});

export type CollectionDeductionRowInput = z.infer<typeof collectionDeductionRowSchema>;

export const collectionInputSchema = z
  .object({
    customerId: z.string().min(1, "Customer is required."),
    date: ymd,
    method: z.enum(COLLECTION_METHODS, { message: "Pick a payment method." }),
    reference: z
      .string()
      .trim()
      .max(100)
      .transform((v) => v || null),
    checkBank: z
      .string()
      .trim()
      .max(100)
      .transform((v) => v || null),
    checkDate: z
      .string()
      .trim()
      .transform((v) => (v ? v : null))
      .pipe(z.union([ymd, z.null()])),
    receiptNo: z
      .string()
      .trim()
      .max(64)
      .transform((v) => v || null),
    amountReceived: moneyStr,
    // Collection fee (REQ-COLLECTION-FEES-001): optional fee the channel
    // kept out of the amount received. Optional so direct service callers
    // that predate the field keep today's behaviour; the form always
    // posts it (blank = "0"). Bounds are enforced in the service.
    feeAmount: optionalMoney.optional(),
    // Deduction rows (ERP payment-entry model, 2026-11-28): generalises
    // feeAmount. Optional so direct service callers that predate the
    // field keep today's behaviour; bounds are enforced in the service.
    deductions: z.array(collectionDeductionRowSchema).max(20).optional(),
    // Audit E: deposit / advance — the full amount stays as customer credit.
    isDeposit: z.boolean().default(false),
    // BIR 2307 in one pass (Dec 21 report): period the certificate(s) cover,
    // and whether they are already received when the collection is logged.
    // All optional so direct service callers keep today's PENDING behaviour.
    w2307PeriodFrom: optionalYmdOrNull,
    w2307PeriodTo: optionalYmdOrNull,
    w2307Received: z.boolean().default(false),
    w2307ReceivedAt: optionalYmdOrNull,
    // Optional cash account (Part 7a). Blank = not assigned.
    cashAccountId: z
      .string()
      .trim()
      .transform((v) => v || null)
      .nullable()
      .optional(),
    notes: z
      .string()
      .trim()
      .max(5000)
      .transform((v) => v || null),
    allocations: z.array(allocationRowSchema).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.method === "CHECK") {
      if (!v.reference) ctx.addIssue({ code: "custom", message: "Check number is required.", path: ["reference"] });
      if (!v.checkBank) ctx.addIssue({ code: "custom", message: "Bank is required for checks.", path: ["checkBank"] });
    }
    if ((v.method === "BANK_TRANSFER" || v.method === "GCASH") && !v.reference) {
      ctx.addIssue({ code: "custom", message: "Reference number is required.", path: ["reference"] });
    }
    // 2307 period: both ends or neither; end never before start.
    if ((v.w2307PeriodFrom === null) !== (v.w2307PeriodTo === null)) {
      ctx.addIssue({
        code: "custom",
        message: "Set both the 2307 period start and end, or leave both blank.",
        path: [v.w2307PeriodFrom === null ? "w2307PeriodFrom" : "w2307PeriodTo"],
      });
    } else if (
      v.w2307PeriodFrom &&
      v.w2307PeriodTo &&
      v.w2307PeriodTo.getTime() < v.w2307PeriodFrom.getTime()
    ) {
      ctx.addIssue({
        code: "custom",
        message: "The 2307 period end can't be before its start.",
        path: ["w2307PeriodTo"],
      });
    }
    if (v.w2307Received && !v.w2307ReceivedAt) {
      ctx.addIssue({
        code: "custom",
        message: "Pick the date the 2307 certificate was received.",
        path: ["w2307ReceivedAt"],
      });
    }
    // A withheld amount without a rate saves as 0.0000 on the 2307 line — fail closed (mirrors payables).
    v.allocations.forEach((a, i) => {
      if (Number(a.withholdingApplied) > 0 && a.withholdingRate != null && Number(a.withholdingRate) <= 0) {
        ctx.addIssue({ code: "custom", message: "Enter the withholding rate for this bill.", path: ["allocations", i, "withholdingRate"] });
      }
      a.codes?.forEach((c, j) => {
        if (Number(c.amount) > 0 && Number(c.rate) <= 0) {
          ctx.addIssue({ code: "custom", message: "Enter the withholding rate for this bill.", path: ["allocations", i, "codes", j, "rate"] });
        }
      });
    });
  });

export type CollectionInput = z.infer<typeof collectionInputSchema>;
export type AllocationRowInput = z.infer<typeof allocationRowSchema>;

/** Apply unapplied customer credit from existing collections onto open billings. */
export const applyCreditInputSchema = z.object({
  customerId: z.string().min(1),
  allocations: z
    .array(
      z
        .object({
          collectionId: z.string().min(1),
          billingId: z.string().min(1),
          cashApplied: moneyStr,
          withholdingApplied: optionalMoney,
          withholdingRate: z
            .string()
            .trim()
            .transform((v) => v || null)
            .nullable()
            .optional(),
          atcCode: z
            .string()
            .trim()
            .max(20)
            .transform((v) => v || null)
            .nullable()
            .optional(),
        })
        .superRefine((row, ctx) => {
          // Credit is cash-only; any withholding would shrink AR without consuming credit.
          const wh = (row.withholdingApplied ?? "0").trim();
          if (!/^0+(\.0+)?$/.test(wh)) {
            ctx.addIssue({
              code: "custom",
              message:
                "Withholding can't be applied from customer credit. Record 2307 when you collect the payment, then apply cash credit only.",
              path: ["withholdingApplied"],
            });
          }
        }),
    )
    .min(1, "Allocate at least one amount."),
});

export type ApplyCreditInput = z.infer<typeof applyCreditInputSchema>;

/** Simple UI shape: apply this much credit onto one open billing (FIFO across credit sources). */
export const applyCreditSimpleSchema = z.object({
  customerId: z.string().min(1, "Customer is required."),
  billingId: z.string().min(1, "Pick an open billing."),
  amount: moneyStr,
});

export type ApplyCreditSimpleInput = z.infer<typeof applyCreditSimpleSchema>;

export const mark2307ReceivedSchema = z.object({
  receivedAt: ymd,
  notes: z
    .string()
    .trim()
    .max(5000)
    .transform((v) => v || null),
});

export type Mark2307ReceivedInput = z.infer<typeof mark2307ReceivedSchema>;

export function parseBillingForm(form: FormData): { ok: true; data: BillingInput } | { ok: false; fieldErrors: Record<string, string>; values: Record<string, string> } {
  const values = {
    salesOrderId: String(form.get("salesOrderId") ?? ""),
    amount: String(form.get("amount") ?? ""),
    invoiceNo: String(form.get("invoiceNo") ?? ""),
    invoiceDate: String(form.get("invoiceDate") ?? ""),
    dueDate: String(form.get("dueDate") ?? ""),
    notes: String(form.get("notes") ?? ""),
  };
  const parsed = billingInputSchema.safeParse(values);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[i.path.join(".") || "_"] ??= i.message;
    return { ok: false, fieldErrors, values };
  }
  return { ok: true, data: parsed.data };
}

export function parseCollectionForm(form: FormData): { ok: true; data: CollectionInput } | { ok: false; fieldErrors: Record<string, string>; values: Record<string, string> } {
  const allocationBillingIds = form.getAll("allocBillingId").map(String);
  const codeBillingIds = form.getAll("allocCodeBillingId").map(String);
  const codeRates = form.getAll("allocCodeRate").map(String);
  const codeAtcs = form.getAll("allocCodeAtc").map(String);
  const codeAmounts = form.getAll("allocCodeAmount").map(String);
  const codesByBilling = new Map<string, { rate: string; atcCode: string | null; amount: string }[]>();
  for (let i = 0; i < codeBillingIds.length; i++) {
    const billingId = codeBillingIds[i]!;
    const amount = (codeAmounts[i] ?? "").trim();
    if (!billingId || !amount || Number(amount) <= 0) continue;
    const list = codesByBilling.get(billingId) ?? [];
    list.push({
      rate: (codeRates[i] ?? "").trim() || "0.0000",
      atcCode: (codeAtcs[i] ?? "").trim() || null,
      amount,
    });
    codesByBilling.set(billingId, list);
  }

  const allocations = allocationBillingIds
    .map((billingId, i) => {
      const codes = codesByBilling.get(billingId);
      const withholdingApplied = String(form.getAll("allocWithholding")[i] ?? "0");
      return {
        billingId,
        cashApplied: String(form.getAll("allocCash")[i] ?? "0"),
        withholdingApplied,
        withholdingRate: String(form.getAll("allocRate")[i] ?? "") || null,
        atcCode: String(form.getAll("allocAtc")[i] ?? "") || null,
        ...(codes?.length ? { codes } : {}),
      };
    })
    .filter((a) => a.billingId && (Number(a.cashApplied) > 0 || Number(a.withholdingApplied) > 0));

  const deductionKinds = form.getAll("deductionKind").map(String);
  const deductionLabels = form.getAll("deductionLabel").map(String);
  const deductionAmounts = form.getAll("deductionAmount").map(String);
  const deductionCash = form.getAll("deductionCashAffecting").map(String);
  const deductions = deductionKinds
    .map((kind, i) => ({
      kind: kind === "OTHER" ? ("OTHER" as const) : ("FEE" as const),
      label: (deductionLabels[i] ?? "").trim() || null,
      amount: (deductionAmounts[i] ?? "").trim(),
      cashAffecting: deductionCash[i] !== "settlement",
    }))
    .filter((d) => d.amount !== "" && Number(d.amount) !== 0);

  const values: Record<string, string> = {
    customerId: String(form.get("customerId") ?? ""),
    date: String(form.get("date") ?? ""),
    method: String(form.get("method") ?? ""),
    reference: String(form.get("reference") ?? ""),
    checkBank: String(form.get("checkBank") ?? ""),
    checkDate: String(form.get("checkDate") ?? ""),
    receiptNo: String(form.get("receiptNo") ?? ""),
    amountReceived: String(form.get("amountReceived") ?? ""),
    feeAmount: String(form.get("feeAmount") ?? ""),
    w2307PeriodFrom: String(form.get("w2307PeriodFrom") ?? ""),
    w2307PeriodTo: String(form.get("w2307PeriodTo") ?? ""),
    w2307ReceivedAt: String(form.get("w2307ReceivedAt") ?? ""),
    cashAccountId: String(form.get("cashAccountId") ?? ""),
    notes: String(form.get("notes") ?? ""),
  };
  const w2307ReceivedRaw = form.get("w2307Received");
  const w2307Received = w2307ReceivedRaw === "on" || w2307ReceivedRaw === "1";
  const parsed = collectionInputSchema.safeParse({
    ...values,
    allocations,
    deductions,
    isDeposit: form.get("isDeposit") === "on",
    w2307Received,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[i.path.join(".") || "_"] ??= i.message;
    return { ok: false, fieldErrors, values };
  }
  return { ok: true, data: parsed.data };
}
