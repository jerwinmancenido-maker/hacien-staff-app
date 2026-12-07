"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, requireActionPermission } from "@/lib/auth/current-user";
import { assertCanDeleteDocument, assertCanVoid } from "@/lib/permissions";
import { runAction } from "@/lib/actions";
import { db } from "@/lib/db";
import { createAttachments, discardUploads, prepareUploads } from "@/lib/services/attachments";
import { isoDate } from "@/lib/format";
import {
  approveQuote,
  buildQuoteEmailDraft,
  convertQuoteToSalesOrder,
  copyQuote,
  createQuote,
  markQuoteLost,
  confirmNoneAndMarkQuoteSent,
  markQuoteSent,
  recordQuoteAcceptance,
  refreshQuoteCompanyDetails,
  rejectQuote,
  updateQuote,
  voidQuote,
  type EmailDraft,
} from "@/lib/services/quotes";
import { deleteQuote } from "@/lib/services/document-delete";
import { acceptanceInputSchema, convertInputSchema, quoteInputSchemaForSave, voidReasonSchema } from "@/lib/validation/quotes";
import { getQuoteView } from "@/lib/quotes/views";
import { str, zodFieldErrors, type FormState } from "@/lib/validation/forms";
import { duplicateWarningMessage, findDuplicateNames, type NameMatch } from "@/lib/duplicates";
import {
  computeSkuDivergences,
  divergenceWarningLine,
  isDivergenceConfirmed,
  skuLineFields,
} from "@/lib/store-catalogue/divergence";
import { saveAddress } from "@/lib/services/addresses";
import { addressSchema } from "@/lib/validation/addresses";
import { toEditorAddressOption } from "./editor-data";
import type { EditorAddressOption } from "@/components/docs/DocumentEditor";

function readJson(form: FormData, key: string): unknown {
  try {
    return JSON.parse(str(form, key));
  } catch {
    return null;
  }
}

/** Create (id null) or edit a quote. The editor posts everything as JSON in "payload". */
export async function saveQuoteAction(id: string | null, _prev: FormState, form: FormData): Promise<FormState> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const raw = readJson(form, "payload");
    // Same-day validUntil is rejected for new quotes and for any date change.
    // An existing quote keeps saving when its stored pair is left as-is.
    let stored: { date: string; validUntil: string } | null = null;
    if (id) {
      const existing = await db.quote.findUnique({ where: { id }, select: { date: true, validUntil: true } });
      if (existing) stored = { date: isoDate(existing.date), validUntil: isoDate(existing.validUntil) };
    }
    const parsed = quoteInputSchemaForSave(raw, stored).safeParse(raw);
    if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };
    // Finding 1364: a line ticked "Add to Items" whose description
    // near-matches an existing product warns BEFORE anything is saved (the
    // shared mechanism, lib/duplicates). The editor resubmits with
    // confirmDuplicateName=1 to proceed; confirmed matches ride into the
    // save so each auto-created item records them on its create audit row.
    const confirmedItemDuplicates = new Map<number, NameMatch[]>();
    for (const [index, item] of parsed.data.items.entries()) {
      if (item.itemId || !item.newCatalog) continue;
      const dupes = await findDuplicateNames(db, "item", item.description.trim());
      if (dupes.length) confirmedItemDuplicates.set(index, dupes);
    }
    // Catalogue plan §3.4 (delta round 7): the SKU-divergence gate is
    // independent of the duplicate-name gate, carries its own flag, and is
    // evaluated on EVERY submission alongside it. Detection runs over the
    // submitted lines here, before the service is called — the same
    // pre-save position as the duplicate-name check. A group is confirmed
    // only when the resubmission carries the flag AND echoes the group's
    // SKU in confirmSkuDivergenceSkus (the SKUs whose warnings were shown).
    const divergences = computeSkuDivergences(
      parsed.data.items
        .filter((item) => !item.itemId && item.newCatalog)
        .map((item) => ({
          sku: item.newCatalog!.sku,
          fields: skuLineFields({
            name: item.description,
            brand: item.newCatalog!.brand,
            model: item.newCatalog!.model,
            category: item.newCatalog!.category,
            unit: item.unit,
            kind: item.kind,
            details: item.newCatalog!.details,
          }),
        })),
    );
    // The echo carries, per SKU, the differing-field set that was
    // DISPLAYED (frozen by the editor at warning-display time). A group is
    // confirmed only when the recomputed field set equals the echoed set
    // for that SKU — a new differing field means the warning shows again
    // (review round 1, fix 7).
    let echoedConfirmations: { sku: string; fields: string[] }[] = [];
    try {
      const rawEcho = JSON.parse(str(form, "confirmSkuDivergenceSkus") || "[]") as unknown;
      if (Array.isArray(rawEcho)) {
        echoedConfirmations = rawEcho.flatMap((v) => {
          if (!v || typeof v !== "object") return [];
          const sku = (v as { sku?: unknown }).sku;
          const fields = (v as { fields?: unknown }).fields;
          if (typeof sku !== "string" || !Array.isArray(fields)) return [];
          return [{ sku, fields: fields.filter((f): f is string => typeof f === "string") }];
        });
      }
    } catch {
      echoedConfirmations = [];
    }
    const divergenceFlag = str(form, "confirmSkuDivergence") === "1";
    const confirmedSkuDivergences = new Map<string, readonly string[]>();
    const unconfirmedDivergences = divergences.filter((d) => {
      const confirmed = divergenceFlag && isDivergenceConfirmed(d, echoedConfirmations);
      if (confirmed) confirmedSkuDivergences.set(d.skuKey, d.fields);
      return !confirmed;
    });
    // Gate composition: every unconfirmed warning from BOTH gates is
    // composed into the one withheld response; nothing is saved.
    const warningLines: string[] = [];
    if (confirmedItemDuplicates.size && str(form, "confirmDuplicateName") !== "1") {
      warningLines.push(
        ...[...confirmedItemDuplicates.entries()].map(
          ([index, dupes]) =>
            `Line ${index + 1} ("${parsed.data.items[index]!.description.trim()}"): ${duplicateWarningMessage("item", dupes)}`,
        ),
      );
    }
    warningLines.push(...unconfirmedDivergences.map(divergenceWarningLine));
    if (warningLines.length) {
      return { warning: warningLines.join(" ") };
    }
    const quote = id
      ? await updateQuote(id, parsed.data, user, { confirmedItemDuplicates, confirmedSkuDivergences })
      : await createQuote(parsed.data, user, { confirmedItemDuplicates, confirmedSkuDivergences });
    // Mark as sent in this same request. A successful save redirects, so the
    // editor never sees ok and cannot call markQuoteSent afterwards.
    if (id && str(form, "alsoMarkSent") === "1") {
      await markQuoteSent(quote.id, user, { confirmedWarnings: str(form, "alsoMarkSentConfirmed") === "1" });
    }
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${quote.id}`);
    goTo = `/quotes/${quote.id}`;
    return { ok: true };
  });
  if (goTo) redirect(goTo);
  return result;
}

export async function markQuoteSentAction(id: string, confirmedWarnings = false): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await markQuoteSent(id, user, { confirmedWarnings });
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    return { ok: true, message: "Marked as sent." };
  });
}

/** "Yes, none" on the submit confirm: store explicit none, then mark as sent. */
export async function confirmNoneAndMarkQuoteSentAction(id: string, confirmedWarnings = false): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await confirmNoneAndMarkQuoteSent(id, user, { confirmedWarnings });
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    return { ok: true, message: "Marked as sent with no withholding." };
  });
}

export async function markQuoteLostAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await markQuoteLost(id, user);
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    return { ok: true, message: "Marked as lost." };
  });
}

/** S-55: copy a quote into a fresh draft (Rev 1). */
export async function duplicateQuoteAction(id: string): Promise<FormState & { newQuoteId?: string }> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const copy = await copyQuote(id, user, 1);
    revalidatePath("/quotes");
    return { ok: true, message: `Duplicated as ${copy.number}.`, newQuoteId: copy.id };
  });
}

/** S-55: copy a quote into a fresh draft with revision + 1. The original is left untouched. */
export async function newRevisionQuoteAction(id: string): Promise<FormState & { newQuoteId?: string }> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const original = await getQuoteView(id, user);
    if (!original) throw new Error("Quote not found.");
    if (original.status !== "SENT" && original.status !== "WON") {
      throw new Error("New revision is for sent or won quotes — a draft is edited in place.");
    }
    const copy = await copyQuote(id, user, original.revision + 1);
    revalidatePath("/quotes");
    return { ok: true, message: `New revision ${copy.number} (Rev ${copy.revision}) created.`, newQuoteId: copy.id };
  });
}

/** Draft quotes only — refresh letterhead from the latest company settings. */
export async function refreshQuoteCompanyDetailsAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await refreshQuoteCompanyDetails(id, user);
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    revalidatePath(`/print/quotes/${id}`);
    return { ok: true, message: "Company details updated from settings." };
  });
}

export async function voidQuoteAction(id: string, reason: string): Promise<FormState> {
  return runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    assertCanVoid(user);
    const parsed = voidReasonSchema.safeParse(reason);
    if (!parsed.success) return { fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." } };
    await voidQuote(id, parsed.data, user);
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    return { ok: true, message: "Quote voided." };
  });
}

export async function deleteQuoteAction(id: string, reason: string): Promise<FormState> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    assertCanDeleteDocument(user);
    const parsed = voidReasonSchema.safeParse(reason);
    if (!parsed.success) return { fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." } };
    const removed = await deleteQuote(id, parsed.data, user);
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${removed.id}`);
    revalidatePath(`/print/quotes/${removed.id}`);
    revalidatePath(`/customers/${removed.customerId}`);
    revalidatePath("/");
    revalidatePath("/reminders");
    goTo = "/quotes";
    return { ok: true, message: "Quote deleted." };
  });
  if (goTo) redirect(goTo);
  return result;
}

export async function convertQuoteAction(id: string, input: { buyerPoNo: string; buyerPoDate: string; deliveryAddressId: string; deliveryAddress?: string; confirmedWarnings?: boolean }): Promise<FormState> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const parsed = convertInputSchema.safeParse(input);
    if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };
    const so = await convertQuoteToSalesOrder(id, parsed.data, user, { confirmedWarnings: input.confirmedWarnings === true });
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    revalidatePath("/sales-orders");
    goTo = `/sales-orders/${so.id}`;
    return { ok: true };
  });
  if (goTo) redirect(goTo);
  return result;
}

/**
 * Quote editor "+ Add new address": saves a DELIVERY address to the
 * customer (same service + validation as the customer profile) and returns
 * it shaped for the editor's delivery picker, which picks it at once.
 */
export async function createQuoteAddressAction(
  customerId: string,
  input: { label: string; street: string; barangay: string; cityMunicipality: string; province: string; zip: string },
): Promise<FormState & { address?: EditorAddressOption }> {
  let address: EditorAddressOption | undefined;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const parsed = addressSchema.safeParse({ kind: "DELIVERY", isDefault: false, ...input });
    if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };
    const saved = await saveAddress(null, { kind: "customer", id: customerId }, parsed.data, user.id);
    address = toEditorAddressOption(saved);
    revalidatePath(`/customers/${customerId}`);
    return { ok: true, message: "Address added." };
  });
  return address ? { ...result, address } : result;
}

/** Builds the email draft and logs it. Never sends anything. */
export async function emailDraftAction(id: string, confirmedWarnings = false): Promise<FormState & { draft?: EmailDraft }> {
  let draft: EmailDraft | undefined;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    draft = await buildQuoteEmailDraft(id, user, { confirmedWarnings });
    revalidatePath(`/quotes/${id}`);
    return { ok: true };
  });
  return draft ? { ...result, draft } : result;
}

export async function approveQuoteAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("approve");
    await approveQuote(id, user);
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    revalidatePath("/");
    return { ok: true, message: "Quote approved." };
  });
}

export async function rejectQuoteAction(id: string, reason: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("approve");
    const why = reason.trim();
    if (!why) return { fieldErrors: { reason: "Give a reason." }, message: "Give a reason for rejecting this quote." };
    await rejectQuote(id, why, user);
    revalidatePath("/quotes");
    revalidatePath(`/quotes/${id}`);
    revalidatePath("/");
    return { ok: true, message: "Quote rejected." };
  });
}

/** Audit (2026-11-05): record customer acceptance (date, name, how) on a quote. */
export async function recordQuoteAcceptanceAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const parsed = acceptanceInputSchema.safeParse({
      acceptedAt: str(form, "acceptedAt"),
      acceptedBy: str(form, "acceptedBy"),
      acceptedVia: str(form, "acceptedVia"),
    });
    if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error), message: "Fix the fields marked below." };
    await recordQuoteAcceptance(id, parsed.data, user);
    revalidatePath(`/quotes/${id}`);
    return { ok: true, message: "Acceptance recorded." };
  });
}

/** S-70: upload a signed conforme scan and save it on the quote. */
export async function uploadQuoteConformeAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { fieldErrors: { file: "Pick a file to upload." } };
    const uploads = await prepareUploads([{ name: file.name, size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) }]);
    try {
      await db.$transaction(async (tx) => {
        await createAttachments(tx, uploads, { quoteId: id }, user.id);
      });
    } catch (e) {
      await discardUploads(uploads);
      throw e;
    }
    revalidatePath(`/quotes/${id}`);
    return { ok: true, message: "Signed conforme uploaded." };
  });
}
