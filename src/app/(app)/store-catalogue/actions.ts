"use server";

// Store Catalogue actions (catalogue plan §4.5 permission split, enforced
// HERE at the action layer, not just hidden in the UI):
//   view = view · edit = edit_data · publish / unpublish / firm-price /
//   vocabulary edit = approve (the service also enforces publish and
//   keep-firm; the vocabulary helper enforces approve because the
//   settings store is generic).

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActionPermission } from "@/lib/auth/current-user";
import { runAction } from "@/lib/actions";
import { db } from "@/lib/db";
import { storeCatalogueService as svc, type CatalogueRecordInput } from "@/lib/store-catalogue";
import { deleteCataloguePhoto, uploadCataloguePhoto } from "@/lib/store-catalogue/photo-upload";
import { parseVocabularyText, saveVocabulary } from "@/lib/store-catalogue/vocabulary";
import { formValues, str, type FormState } from "@/lib/validation/forms";

function revalidateCatalogue(id?: string) {
  revalidatePath("/store-catalogue");
  if (id) revalidatePath(`/store-catalogue/${id}`);
  revalidatePath("/items");
}

const blankToNull = (v: string) => {
  const t = v.trim();
  return t === "" ? null : t;
};
const intOrNull = (v: string) => {
  const t = v.trim();
  if (t === "") return null;
  const n = Number.parseInt(t, 10);
  return Number.isFinite(n) ? n : null;
};

/** The catalogue editor's save: a Website-panel save (detail plan T4/T5)
 * through saveWebsiteRecord — the service's write-rule matrix decides,
 * and an Approver's gate-empty save publishes in the same action. */
export async function saveCatalogueRecordAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const priceState = str(form, "priceState");
    const termOptionsText = str(form, "termOptions").trim();
    const input: CatalogueRecordInput = {
      shelf: (str(form, "shelf") || undefined) as CatalogueRecordInput["shelf"],
      sellingPrice: blankToNull(str(form, "sellingPrice")),
      priceState: (priceState || undefined) as CatalogueRecordInput["priceState"],
      priceConfirmed: str(form, "priceConfirmed") === "1",
      availability: (str(form, "availability") || undefined) as CatalogueRecordInput["availability"],
      specSource: form.get("specSource") == null ? undefined : blankToNull(str(form, "specSource")),
      publicShortDescription: blankToNull(str(form, "publicShortDescription")),
      publicLongDescription: blankToNull(str(form, "publicLongDescription")),
      storeCategorySlug: blankToNull(str(form, "storeCategorySlug")),
      seoTitle: blankToNull(str(form, "seoTitle")),
      seoDescription: blankToNull(str(form, "seoDescription")),
      productSlug: blankToNull(str(form, "productSlug")),
      searchTerms: blankToNull(str(form, "searchTerms")),
      planName: blankToNull(str(form, "planName")),
      publisher: blankToNull(str(form, "publisher")),
      termOptions: termOptionsText === "" ? null : termOptionsText.split(",").map((t) => t.trim()).filter(Boolean),
      seatsMin: intOrNull(str(form, "seatsMin")),
      seatsMax: intOrNull(str(form, "seatsMax")),
      seatsStep: intOrNull(str(form, "seatsStep")),
      billingShape: blankToNull(str(form, "billingShape")),
      renewalBehaviour: blankToNull(str(form, "renewalBehaviour")),
      expectedUpdatedAt: str(form, "updatedAt") || undefined,
    };
    const result = await svc.saveWebsiteRecord(id, input, user);
    revalidateCatalogue(id);
    return { ok: true, message: result.message };
  }, values);
}

/** Start a catalogue entry for an Item (§4.2 "not yet catalogued" +
 * §4.1 Items cross-links): creates the draft record defaulted to
 * on-quotation / quote-only and lands on its edit screen. */
export async function startCatalogueEntryAction(itemId: string): Promise<FormState> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const existing = await db.storeCatalogueItem.findUnique({ where: { itemId }, select: { id: true } });
    if (existing) {
      goTo = `/store-catalogue/${existing.id}`;
      return { ok: true };
    }
    const record = await svc.createRecord({ itemId }, user);
    revalidateCatalogue(record.id);
    goTo = `/store-catalogue/${record.id}`;
    return { ok: true };
  });
  if (goTo) redirect(goTo);
  return result;
}

/** Explicit Publish (T11): approve-only. A refusal returns the named
 * blocking issues in plain words — it is a readiness state, not an
 * error: pre-PR-3 every record is refused on the missing photo. */
export async function publishCatalogueAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("approve");
    const issues = await svc.publishIssues(id);
    const result = await svc.explicitPublish(id, user);
    revalidateCatalogue(id);
    if (!result.published) {
      const blocking = issues.blocking.map((i) => i.message).join(" ");
      return {
        ok: false,
        message: blocking
          ? `Not published yet — still needed: ${blocking}`
          : `Not published: ${result.reason}`,
      };
    }
    const warnings = issues.warnings.map((i) => i.message).join(" ");
    return { ok: true, message: warnings ? `Now live on the website. Note: ${warnings}` : "Now live on the website." };
  });
}

/** Explicit Unpublish (T11): approve-only, through the service's one
 * not-served path so the switch surfaces never diverge. */
export async function unpublishCatalogueAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("approve");
    await svc.unpublish(id, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Unpublished — the listing is off the website." };
  });
}

/** Hide: a served-set exit through an availability edit. edit_data on a
 * never-published record; on a PUBLISHED record the service's hide gate
 * (writeRecord) reserves it to Approvers, mirroring the switch-off rule
 * - the refusal surfaces here as the plain-words Approver message. */
export async function hideCatalogueAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const record = await svc.getRecord(id);
    if (!record) return { message: "That catalogue record no longer exists." };
    await svc.updateRecord(id, { availability: "HIDDEN", expectedUpdatedAt: record.updatedAt.toISOString() }, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Hidden — the store no longer shows this listing." };
  });
}

/** Unhide: back into the served set at quote-only (the safe middle);
 * the service re-runs the served-set SKU check on entry. On a
 * PUBLISHED-hidden record the service's unhide gate reserves the
 * return to the served set to Approvers (edit_data still suffices
 * for a never-published record). */
export async function unhideCatalogueAction(id: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const record = await svc.getRecord(id);
    if (!record) return { message: "That catalogue record no longer exists." };
    await svc.updateRecord(id, { availability: "QUOTE_ONLY", expectedUpdatedAt: record.updatedAt.toISOString() }, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Unhidden — the listing is back on the store as quote-only." };
  });
}

/** The intent switch (detail plan §5.2): the catalogue-editor surface —
 * ON runs the completion evaluation, OFF takes the one not-served path. */
export async function setCatalogueIntentAction(id: string, on: boolean): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    // Shelf-2 defence in depth (review round 1): the editor renders no
    // switch for itemId = null records, the service refuses intent writes
    // on them too, and this action refuses before either is reached — a
    // forged form cannot unpublish a Shelf-2 record through the switch.
    const existingRecord = await svc.getRecord(id);
    if (!existingRecord) return { message: "That catalogue record no longer exists." };
    if (existingRecord.itemId == null) {
      return {
        message:
          "This is a subscription (Shelf-2) record — it has no Show-on-website switch in this version. Use Publish and Unpublish to control whether it is live.",
      };
    }
    if (on) {
      const result = await svc.setIntentOn(id, user, { surface: "panel" });
      revalidateCatalogue(id);
      return { ok: true, message: result.message };
    }
    await svc.setIntentOff(id, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Show on website is off." };
  });
}

/** Worklist disposition: ignore one draft with a reason, or un-ignore. */
export async function setCatalogueDispositionAction(id: string, ignored: boolean, reason: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await svc.setDisposition(id, { ignored, reason }, user);
    revalidateCatalogue(id);
    return { ok: true, message: ignored ? "Draft ignored — it leaves the default worklist view." : "Draft is back in preparation." };
  });
}

/** Bulk dismiss: ignore many drafts with one reason (detail plan §4). */
export async function bulkDismissCatalogueAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const ids = form.getAll("ids").map((v) => String(v)).filter(Boolean);
    const reason = str(form, "reason");
    if (ids.length === 0) return { values, message: "Tick at least one draft to dismiss." };
    const count = await svc.bulkDismiss(ids, reason, user);
    revalidateCatalogue();
    return { ok: true, message: count === 1 ? "1 draft ignored." : `${count} drafts ignored.` };
  }, values);
}

/** Category vocabulary save (§4.5): approve at this action layer (and in
 * the helper), baseVersionId threaded from the rendered snapshot; a
 * SettingsConflictError surfaces as the reload-and-retry message. */
export async function saveVocabularyAction(_prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("approve");
    const parsed = parseVocabularyText(str(form, "vocabulary"));
    if ("error" in parsed) return { values, fieldErrors: { vocabulary: parsed.error }, message: parsed.error };
    const result = await saveVocabulary(user, parsed.slugs, str(form, "baseVersionId"));
    revalidatePath("/store-catalogue/settings");
    revalidatePath("/store-catalogue");
    return {
      ok: true,
      message: result.changed
        ? `Category list saved as settings version ${result.version}. The publication gate now reads this list.`
        : "Nothing changed — the category list already matches.",
    };
  }, values);
}

/** Form-shaped variant of startCatalogueEntryAction for plain
 * <form action> Start buttons (the FormState variant above is for
 * useFormAction callers). Redirects to the record either way. */
export async function startCatalogueEntryFormAction(itemId: string, _form: FormData): Promise<void> {
  void _form;
  // Routed through runAction like its sibling (review round 1): rule
  // refusals (a SERVICES Item, a vanished Item) become a plain-words
  // message carried back to the by-item page instead of a raw 500, and
  // the service's createRecord lands a racing duplicate Start on the
  // existing record.
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const existing = await db.storeCatalogueItem.findUnique({ where: { itemId }, select: { id: true } });
    if (existing) {
      goTo = `/store-catalogue/${existing.id}`;
      return { ok: true };
    }
    const record = await svc.createRecord({ itemId }, user);
    revalidateCatalogue(record.id);
    goTo = `/store-catalogue/${record.id}`;
    return { ok: true };
  });
  if (goTo) redirect(goTo);
  const failure = result.message ?? "That catalogue entry could not be started.";
  redirect(`/store-catalogue/by-item/${itemId}?startError=${encodeURIComponent(failure)}`);
}

// ---------------------------------------------------------------------------
// Photos (PR 3): upload / text edit / set-primary / reorder / delete.
// Every write goes through the PR 1 service via the photo-upload
// plumbing (bytes sniffed server-side, storage via business-docs
// storage, the service's published-record scrub applies); refusals
// surface in plain words through runAction.
// ---------------------------------------------------------------------------

/** Upload one photo file onto the record. The file arrives as multipart
 * form data; its bytes — never its name — decide whether it is a photo. */
export async function uploadCataloguePhotoAction(id: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const file = form.get("photo");
    if (!(file instanceof File)) return { values, message: "Pick a photo file to upload." };
    const bytes = new Uint8Array(await file.arrayBuffer());
    await uploadCataloguePhoto(id, { name: file.name, size: file.size, bytes }, { altText: blankToNull(str(form, "altText")), caption: blankToNull(str(form, "caption")) }, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Photo added." };
  }, values);
}

/** Edit one photo's caption / alt text (the service's scrub refuses a
 * guarded term on a published record — no write happens then). */
export async function updateCataloguePhotoAction(id: string, photoId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await svc.upsertPhoto(id, { id: photoId, altText: blankToNull(str(form, "altText")), caption: blankToNull(str(form, "caption")) }, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Photo text saved." };
  }, values);
}

/** Set one photo as the record's main photo (exactly one primary — the
 * service clears the others in the same transaction). */
export async function setPrimaryCataloguePhotoAction(id: string, photoId: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await svc.upsertPhoto(id, { id: photoId, isPrimary: true }, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Main photo set." };
  });
}

/** Move one photo one step up or down by swapping sortOrder with its
 * neighbour. Reordering never moves the primary flag (detail plan 5.4). */
export async function moveCataloguePhotoAction(id: string, photoId: string, direction: "up" | "down"): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    // One atomic service mutation (fix M1): the swap is a single
    // transaction — one lock, one audit row, one sync stamp.
    const moved = await svc.swapPhotoOrder(id, photoId, direction, user);
    if (!moved) return { ok: true, message: "Already at the end of the order." };
    revalidateCatalogue(id);
    return { ok: true, message: "Photo order updated." };
  });
}

/** Delete one photo: the service promotes the next photo by sortOrder
 * when the main photo goes; the stored file is discarded after commit. */
export async function deleteCataloguePhotoAction(id: string, photoId: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await deleteCataloguePhoto(id, photoId, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Photo deleted." };
  });
}

// ---------------------------------------------------------------------------
// Specs (PR 4): add / edit / reorder / delete the ordered key/value
// rows. Every write goes through the PR 1 service (the highlight cap,
// the published-record scrub and the child-row audit representation
// all live there); refusals surface in plain words through runAction.
// ---------------------------------------------------------------------------

/** Add a spec row, or save an existing row's label / value / highlight
 * flag. At most 4 rows per record may be highlights — the service
 * refuses a fifth. */
export async function saveCatalogueSpecAction(id: string, specId: string | null, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const label = str(form, "label").trim();
    const value = str(form, "value").trim();
    if (!label || !value) return { values, message: "Give the spec a label and a value." };
    await svc.upsertSpec(id, { id: specId ?? undefined, label, value, isHighlight: str(form, "isHighlight") === "1" }, user);
    revalidateCatalogue(id);
    return { ok: true, message: specId ? "Spec saved." : "Spec added." };
  }, values);
}

/** Move one spec one step up or down by swapping its position with
 * its neighbour's (one atomic service mutation — one audit row, one
 * sync stamp). */
export async function moveCatalogueSpecAction(id: string, specId: string, direction: "up" | "down"): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const moved = await svc.swapSpecOrder(id, specId, direction, user);
    if (!moved) return { ok: true, message: "Already at the end of the order." };
    revalidateCatalogue(id);
    return { ok: true, message: "Spec order updated." };
  });
}

/** Delete one spec row (the service writes the child-row audit row
 * and stamps the parent in the same transaction). */
export async function deleteCatalogueSpecAction(id: string, specId: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await svc.deleteSpec(id, specId, user);
    revalidateCatalogue(id);
    return { ok: true, message: "Spec deleted." };
  });
}

// ---------------------------------------------------------------------------
// FAQs (detail plan §5.4; E3): add / edit / reorder / delete the
// ordered question/answer rows. Every write goes through the PR 1
// service (the published-record scrub and the §3.7 child-row audit
// representation all live there); refusals surface in plain words
// through runAction. FAQs are product-specific — the card carries
// the standing rule against restating the warranty/delivery lines.
// ---------------------------------------------------------------------------

/** Add an FAQ row, or save an existing row's question / answer. */
export async function saveCatalogueFaqAction(id: string, faqId: string | null, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const question = str(form, "question").trim();
    const answer = str(form, "answer").trim();
    if (!question || !answer) return { values, message: "Give the FAQ a question and an answer." };
    await svc.upsertFaq(id, { id: faqId ?? undefined, question, answer }, user);
    revalidateCatalogue(id);
    return { ok: true, message: faqId ? "FAQ saved." : "FAQ added." };
  }, values);
}

/** Move one FAQ one step up or down by swapping its position with
 * its neighbour's (one atomic service mutation — one audit row, one
 * sync stamp). */
export async function moveCatalogueFaqAction(id: string, faqId: string, direction: "up" | "down"): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const moved = await svc.swapFaqOrder(id, faqId, direction, user);
    if (!moved) return { ok: true, message: "Already at the end of the order." };
    revalidateCatalogue(id);
    return { ok: true, message: "FAQ order updated." };
  });
}

/** Delete one FAQ row (the service writes the child-row audit row
 * and stamps the parent in the same transaction). */
export async function deleteCatalogueFaqAction(id: string, faqId: string): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await svc.deleteFaq(id, faqId, user);
    revalidateCatalogue(id);
    return { ok: true, message: "FAQ deleted." };
  });
}

/** Create a Shelf-2 subscription plan record (PR 4): a draft carrying
 * only its plan name; every other plan field is edited on the
 * record's own screen, where the Shelf-2 publish gate reads them.
 * Form-shaped (plain <form action> on the list page); redirects to
 * the new record either way. */
export async function createCataloguePlanFormAction(form: FormData): Promise<void> {
  let goTo: string | null = null;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const planName = str(form, "planName").trim();
    if (!planName) return { message: "Give the plan a name first." };
    const record = await svc.createRecord({ shelf: "SUBSCRIPTIONS", planName }, user);
    revalidateCatalogue(record.id);
    goTo = `/store-catalogue/${record.id}`;
    return { ok: true };
  });
  if (goTo) redirect(goTo);
  const failure = result.message ?? "That plan could not be created.";
  redirect(`/store-catalogue?planError=${encodeURIComponent(failure)}`);
}
