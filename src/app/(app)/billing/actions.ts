"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, requireActionPermission } from "@/lib/auth/current-user";
import { assertCanDeleteDocument, assertCanMarkAdminCheck, assertCanReleaseBookletClaim } from "@/lib/permissions";
import { runAction } from "@/lib/actions";
import { markBillingChecked, recordBilling, updateBilling, updateBillingExpectedDate, voidBilling } from "@/lib/services/billings";
import { deleteBilling, deleteCollection } from "@/lib/services/document-delete";
import { markBookletNumberSpoiled } from "@/lib/services/booklet";
import { releaseBookletSerialClaim } from "@/lib/services/booklet-claim-release";
import type { BookletType } from "@/lib/billing/booklet";
import { addCollectionAttachments, applyCreditSimple, applyCustomerCredit, mark2307Received, markCollectionChecked, recordCollection, voidCollection } from "@/lib/services/collections";
import { toScaled } from "@/lib/quotes/calc";
import {
  applyCreditInputSchema,
  applyCreditSimpleSchema,
  mark2307ReceivedSchema,
  parseBillingForm,
  parseCollectionForm,
} from "@/lib/validation/billing";
import { voidReasonSchema } from "@/lib/validation/quotes";
import { formValues, str, zodFieldErrors, type FormState } from "@/lib/validation/forms";
import { formFiles } from "@/lib/form-files";

function refreshBilling(customerId?: string | null, salesOrderId?: string | null, billingId?: string | null) {
  revalidatePath("/billing", "layout");
  if (billingId) revalidatePath(`/billing/billings/${billingId}`);
  if (customerId) {
    revalidatePath(`/customers/${customerId}`);
    revalidatePath(`/print/statements/${customerId}`);
  }
  if (salesOrderId) revalidatePath(`/sales-orders/${salesOrderId}`);
}

export async function recordBillingAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = parseBillingForm(form);
  if (!parsed.ok) return { values: parsed.values, fieldErrors: parsed.fieldErrors, message: "Fix the fields marked below." };
  const echo = {
    salesOrderId: parsed.data.salesOrderId,
    amount: parsed.data.amount,
    invoiceNo: String(parsed.data.invoiceNo),
    invoiceDate: parsed.data.invoiceDate.toISOString().slice(0, 10),
    dueDate: parsed.data.dueDate.toISOString().slice(0, 10),
    notes: parsed.data.notes ?? "",
  };
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("record_billing");
    const { files, error } = await formFiles(form);
    if (error) return { values: echo, fieldErrors: { files: error } };
    const billing = await recordBilling(parsed.data, user, files);
    refreshBilling(billing.customerId, billing.salesOrderId, billing.id);
    goTo = `/billing/billings/${billing.id}`;
    return { ok: true };
  }, echo);
  if (goTo) redirect(goTo);
  return result;
}

export async function updateBillingAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const parsed = parseBillingForm(form);
  if (!parsed.ok) return { values: parsed.values, fieldErrors: parsed.fieldErrors, message: "Fix the fields marked below." };
  return runAction(async () => {
    const user = await requireActionPermission("manage_billing");
    const billing = await updateBilling(id, parsed.data, user);
    refreshBilling(billing.customerId, billing.salesOrderId, billing.id);
    return { ok: true, message: "Billing updated." };
  });
}

export async function updateBillingExpectedDateAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const rawDate = str(form, "expectedDate");
  const expectedDate = rawDate ? new Date(`${rawDate}T00:00:00.000Z`) : null;
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const billing = await updateBillingExpectedDate(id, expectedDate, user);
    refreshBilling(billing.customerId, billing.salesOrderId, billing.id);
    return { ok: true, message: "Expected by date updated." };
  });
}

export async function updateBillingExpectedDateFormAction(id: string, form: FormData): Promise<void> {
  const rawDate = str(form, "expectedDate");
  const expectedDate = rawDate ? new Date(`${rawDate}T00:00:00.000Z`) : null;
  const user = await requireActionPermission("edit_data");
  const billing = await updateBillingExpectedDate(id, expectedDate, user);
  refreshBilling(billing.customerId, billing.salesOrderId, billing.id);
}

export async function voidBillingAction(id: string, reason: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("manage_billing");
    const parsed = voidReasonSchema.safeParse(reason);
    if (!parsed.success) return { fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." } };
    const billing = await voidBilling(id, parsed.data, user);
    refreshBilling(billing.customerId, billing.salesOrderId, billing.id);
    return { ok: true, message: "Billing voided." };
  });
}

export async function deleteBillingAction(id: string, reason: string): Promise<FormState> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    assertCanDeleteDocument(user);
    const parsed = voidReasonSchema.safeParse(reason);
    if (!parsed.success) return { fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." } };
    const removed = await deleteBilling(id, parsed.data, user);
    refreshBilling(removed.customerId, removed.salesOrderId, removed.id);
    revalidatePath(`/print/billings/${removed.id}`);
    revalidatePath("/books", "layout");
    revalidatePath("/");
    goTo = "/billing/billings";
    return { ok: true, message: "Billing deleted." };
  });
  if (goTo) redirect(goTo);
  return result;
}

export async function recordCollectionAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = parseCollectionForm(form);
  if (!parsed.ok) return { values: parsed.values, fieldErrors: parsed.fieldErrors, message: "Fix the fields marked below." };
  const echo: Record<string, string> = {
    customerId: parsed.data.customerId,
    date: parsed.data.date.toISOString().slice(0, 10),
    method: parsed.data.method,
    reference: parsed.data.reference ?? "",
    checkBank: parsed.data.checkBank ?? "",
    checkDate: parsed.data.checkDate ? parsed.data.checkDate.toISOString().slice(0, 10) : "",
    receiptNo: parsed.data.receiptNo ?? "",
    amountReceived: parsed.data.amountReceived,
    w2307PeriodFrom: parsed.data.w2307PeriodFrom ? parsed.data.w2307PeriodFrom.toISOString().slice(0, 10) : "",
    w2307PeriodTo: parsed.data.w2307PeriodTo ? parsed.data.w2307PeriodTo.toISOString().slice(0, 10) : "",
    w2307Received: parsed.data.w2307Received ? "1" : "",
    w2307ReceivedAt: parsed.data.w2307ReceivedAt ? parsed.data.w2307ReceivedAt.toISOString().slice(0, 10) : "",
    cashAccountId: parsed.data.cashAccountId ?? "",
    notes: parsed.data.notes ?? "",
  };
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("record_billing");
    const { files, error } = await formFiles(form);
    if (error) return { values: echo, fieldErrors: { files: error } };
    const collection = await recordCollection(parsed.data, user, files);
    refreshBilling(collection.customerId, null, null);
    revalidatePath(`/billing/collections/${collection.id}`);
    goTo = `/billing/collections/${collection.id}`;
    return { ok: true };
  }, echo);
  if (goTo) redirect(goTo);
  return result;
}

/**
 * Attach supporting files to a posted collection (Dec 21 report, item 3):
 * same right as recording a collection; never voids or edits the receipt.
 */
export async function addCollectionAttachmentsAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("record_billing");
    const { files, error } = await formFiles(form);
    if (error) return { values, fieldErrors: { files: error } };
    if (files.length === 0) return { values, fieldErrors: { files: "Pick at least one file to attach." }, message: "Pick at least one file to attach." };
    const added = await addCollectionAttachments(id, files, user);
    revalidatePath(`/billing/collections/${id}`);
    return {
      ok: true,
      message: `Attached ${added.attached} file${added.attached === 1 ? "" : "s"} to ${added.number}.`,
    };
  }, values);
}

export async function voidCollectionAction(id: string, reason: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("manage_billing");
    const parsed = voidReasonSchema.safeParse(reason);
    if (!parsed.success) return { fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." } };
    const collection = await voidCollection(id, parsed.data, user);
    refreshBilling(collection.customerId, null, null);
    revalidatePath(`/billing/collections/${id}`);
    return { ok: true, message: "Collection voided." };
  });
}

export async function deleteCollectionAction(id: string, reason: string): Promise<FormState> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    assertCanDeleteDocument(user);
    const parsed = voidReasonSchema.safeParse(reason);
    if (!parsed.success) return { fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." } };
    const removed = await deleteCollection(id, parsed.data, user);
    refreshBilling(removed.customerId, null, null);
    revalidatePath(`/billing/collections/${removed.id}`);
    revalidatePath(`/print/collections/${removed.id}`);
    revalidatePath("/books", "layout");
    revalidatePath("/");
    goTo = "/billing/collections";
    return { ok: true, message: "Collection deleted." };
  });
  if (goTo) redirect(goTo);
  return result;
}

export async function applyCreditAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  const collectionIds = form.getAll("creditCollectionId").map(String);

  // Detailed rows (tests / advanced) or simple UI: customerId + billingId + amount.
  if (collectionIds.length > 0) {
    const allocations = collectionIds
      .map((collectionId, i) => ({
        collectionId,
        billingId: String(form.getAll("creditBillingId")[i] ?? ""),
        cashApplied: String(form.getAll("creditCash")[i] ?? "0"),
        withholdingApplied: String(form.getAll("creditWithholding")[i] ?? "0"),
        withholdingRate: String(form.getAll("creditRate")[i] ?? "") || null,
        atcCode: String(form.getAll("creditAtc")[i] ?? "") || null,
      }))
      .filter((a) => a.collectionId && a.billingId && a.cashApplied !== "" && a.cashApplied !== "0" && a.cashApplied !== "0.00");

    const parsed = applyCreditInputSchema.safeParse({
      customerId: str(form, "customerId"),
      allocations,
    });
    if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };

    return runAction(async () => {
      const user = await requireActionPermission("manage_billing");
      await applyCustomerCredit(parsed.data, user);
      refreshBilling(parsed.data.customerId, null, null);
      return { ok: true, message: "Credit applied." };
    }, values);
  }

  const simple = applyCreditSimpleSchema.safeParse({
    customerId: str(form, "customerId"),
    billingId: str(form, "billingId"),
    amount: str(form, "amount"),
  });
  if (!simple.success) return { values, fieldErrors: zodFieldErrors(simple.error), message: "Fix the fields marked below." };

  return runAction(async () => {
    const user = await requireActionPermission("manage_billing");
    const { customerId, billingId, amount } = simple.data;
    if (toScaled(amount, 2) <= 0n) {
      return {
        values,
        fieldErrors: { amount: "Enter an amount greater than 0." },
        message: "Enter how much credit to apply.",
      };
    }
    // Audit D: the service draws FIFO across collection cash AND return
    // credit in one transaction; the plan lives there, not in the action.
    await applyCreditSimple(customerId, billingId, amount, user);
    refreshBilling(customerId, null, null);
    return { ok: true, message: "Credit applied." };
  }, values);
}

export async function markBillingCheckedAction(id: string): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  assertCanMarkAdminCheck(user);
  const billing = await markBillingChecked(id, user);
  refreshBilling(billing.customerId, billing.salesOrderId, billing.id);
}

export async function markCollectionCheckedAction(id: string): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  assertCanMarkAdminCheck(user);
  const collection = await markCollectionChecked(id, user);
  refreshBilling(collection.customerId, null, null);
  revalidatePath(`/billing/collections/${id}`);
}

export async function mark2307ReceivedAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  const parsed = mark2307ReceivedSchema.safeParse({
    receivedAt: str(form, "receivedAt"),
    notes: str(form, "notes"),
  });
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };
  return runAction(async () => {
    const user = await requireActionPermission("manage_billing");
    const { files, error } = await formFiles(form);
    if (error) return { values, fieldErrors: { files: error } };
    await mark2307Received(id, parsed.data, user, files);
    revalidatePath("/billing/2307");
    revalidatePath("/billing", "layout");
    return { ok: true, message: "2307 marked received." };
  }, values);
}

export async function markBookletNumberSpoiledAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  const type = (str(form, "type") || "SI") as BookletType;
  const number = Number(str(form, "number") || 0);
  const reason = str(form, "reason") || "";

  return runAction(async () => {
    const user = await requireActionPermission("record_billing");
    const { files, error } = await formFiles(form);
    if (error) return { values, fieldErrors: { files: error } };
    await markBookletNumberSpoiled({ type, number, reason }, user, files);
    revalidatePath("/billing/booklet");
    revalidatePath("/");
    return { ok: true, message: `Marked ${type} no. ${String(number).padStart(3, "0")} spoiled.` };
  }, values);
}

export async function releaseBookletSerialClaimAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  const type = (str(form, "type") || "SI") as BookletType;
  const number = Number(str(form, "number") || 0);
  const reason = str(form, "reason") || "";

  return runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    assertCanReleaseBookletClaim(user);
    const released = await releaseBookletSerialClaim({ type, number, reason }, user);
    revalidatePath("/billing/booklet");
    revalidatePath("/");
    return {
      ok: true,
      message: `Released the claim on ${type} no. ${String(number).padStart(3, "0")}.`,
      // PR-H: the form renders the success sentence matching this
      // classification instead of the old static free-to-claim line.
      releasedNumberStatus: released.claimable ? ("claimable" as const) : ("voided-spoiled" as const),
    };
  }, values);
}
