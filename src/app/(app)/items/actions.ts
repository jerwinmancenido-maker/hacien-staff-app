"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActionPermission } from "@/lib/auth/current-user";
import { runAction } from "@/lib/actions";
import { itemSchema } from "@/lib/validation/items";
import { saveItem, setItemActive, setItemActiveWithReport } from "@/lib/services/items";
import { reviewDuplicatePair } from "@/lib/services/item-duplicates";
import { storeCatalogueService } from "@/lib/store-catalogue";
import { websiteOffConfirm } from "@/lib/store-catalogue/panel-state";
import { db } from "@/lib/db";
import { duplicateWarningMessage, findDuplicateNames } from "@/lib/duplicates";
import { formValues, str, zodFieldErrors, type FormState } from "@/lib/validation/forms";

const FIELDS = ["name", "brand", "model", "category", "sku", "unit", "kind", "details", "defaultUnitPrice", "updatedAt"] as const;

export async function saveItemAction(id: string | null, _prev: FormState, form: FormData): Promise<FormState> {
  const values = formValues(form);
  let createdId: string | null = null;
  let intentFailed = false;
  const result = await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const input: Record<string, unknown> = Object.fromEntries(FIELDS.map((f) => [f, str(form, f)]));
    // F36: the stale-edit token is sent only on edits. On create it must be
    // undefined — "" fails the schema's datetime check, which silently
    // blocked every item creation (mirrors the customers action).
    if (!input.updatedAt) input.updatedAt = undefined;
    const parsed = itemSchema().safeParse(input);
    if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };
    // Finding 1364: near-duplicate name warning (create only) — the shared
    // matcher (lib/duplicates); confirmed matches are audit-noted by the
    // service on the create row.
    const dupes = !id ? await findDuplicateNames(db, "item", parsed.data.name) : [];
    if (dupes.length && str(form, "confirmDuplicateName") !== "1") {
      return { values, warning: duplicateWarningMessage("item", dupes) };
    }
    const saved = await saveItem(id, parsed.data, user.id, {
      duplicateNameWarningConfirmed: dupes,
    });
    if (!id) createdId = saved.id;
    // Detail plan §5.2: the create form's Show-on-website switch sets
    // intent only, on the draft saveItem just auto-created (GOODS only —
    // a SERVICES create has no draft and never lists). The panel surface
    // applies, so the completion evaluation runs; a brand-new draft can
    // never be gate-clean (no photo or public copy yet), so it lands in
    // preparation. Edit saves never carry the switch — the Website
    // panel's own action owns intent there (the stale-render rule).
    // The Item save has COMMITTED by this point, so an intent failure
    // must never report as a failed save — and must not leave the user
    // on a live create form either (a resubmit would duplicate the
    // Item). The flow redirects to the created Item either way; on an
    // intent failure the Item page's Website panel carries the notice
    // (?website=switch-failed) next to the switch that retries it.
    if (!id && str(form, "showOnWebsite") === "1" && saved.kind === "GOODS") {
      const draft = await db.storeCatalogueItem.findUnique({ where: { itemId: saved.id }, select: { id: true } });
      if (draft) {
        try {
          await storeCatalogueService.setIntentOn(draft.id, user, { surface: "panel" });
        } catch {
          intentFailed = true;
        }
      }
    }
    revalidatePath("/items");
    revalidatePath(`/items/${saved.id}`);
    return { ok: true, message: "Saved." };
  }, values);
  if (createdId) redirect(intentFailed ? `/items/${createdId}?website=switch-failed` : `/items/${createdId}`);
  return result;
}

export async function setItemActiveAction(id: string, active: boolean): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const { forcedUnpublish } = await setItemActiveWithReport(id, active, user.id);
    revalidatePath("/items");
    revalidatePath(`/items/${id}`);
    if (forcedUnpublish) {
      return {
        ok: true,
        message: `Reactivated. Note: the store listing was unpublished because another live listing now uses SKU ${forcedUnpublish.sku}. Resolve the clash, then publish the listing again.`,
      };
    }
    return { ok: true };
  });
}

/**
 * The Show-on-website switch, Item-side (detail plan §5.2). Two
 * surfaces, one service state machine: the Website panel may
 * completion-publish for an Approver (T1–T5); the Items-list toggle
 * flips intent only and never publishes (T6). OFF takes the service's
 * one not-served path on both surfaces (T7/T8).
 */
async function setItemWebsiteIntent(
  itemId: string,
  on: boolean,
  surface: "panel" | "list",
  confirmedKind: string | null = null,
): Promise<FormState> {
  return runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const item = await db.item.findUnique({ where: { id: itemId } });
    if (!item) return { message: "That item no longer exists." };
    if (item.kind === "SERVICES") {
      return { message: "Services are not store products — they have no website listing." };
    }
    let record = await db.storeCatalogueItem.findUnique({ where: { itemId } });
    if (on) {
      if (!item.active) {
        return { message: "This product is deactivated — reactivate it before switching its listing on." };
      }
      if (!record) {
        // The first switch-ON for a record-less Item creates the draft
        // first (a deliberate staff act — the ordinary catalogue-create
        // action, human-owned from birth), then the intent lands on the
        // new draft (§5.2). GOODS only: SERVICES returned above, and a
        // deactivated product never reaches here (ON is refused above).
        const created = await storeCatalogueService.createRecord({ itemId }, user);
        record = await db.storeCatalogueItem.findUniqueOrThrow({ where: { id: created.id } });
      }
      const result = await storeCatalogueService.setIntentOn(record.id, user, { surface });
      revalidatePath("/items");
      revalidatePath(`/items/${itemId}`);
      revalidatePath("/store-catalogue");
      revalidatePath(`/store-catalogue/${record.id}`);
      return { ok: true, message: result.message };
    }
    if (!record) return { ok: true, message: "Show on website is off." };
    // T7/T8 confirmation is enforced HERE, at submit time, and it is
    // bound to the KIND of consequence: a page can go stale in either
    // direction (unpublished → live, hidden → live, live → hidden), so
    // the confirmation only counts when the kind the user actually
    // confirmed matches the kind the record is in NOW. On a mismatch
    // nothing changes and the CURRENT kind comes back for a re-ask.
    const confirmKind = websiteOffConfirm(record, item);
    if (confirmKind && confirmedKind !== confirmKind) {
      return {
        message:
          confirmKind === "live"
            ? "This product is live — its page will 404 at the next sync. Press Switch off again to confirm."
            : confirmKind === "not_served_hidden"
              ? "This product is already off the website (it is hidden) — switching off unpublishes it, so it won't come back on its own. Press Switch off again to confirm."
              : "This product is already off the website — switching off also stops it coming back if the product is reactivated. Press Switch off again to confirm.",
        confirmKind,
      };
    }
    const wasPublished = !!record.publishedAt;
    await storeCatalogueService.setIntentOff(record.id, user);
    revalidatePath("/items");
    revalidatePath(`/items/${itemId}`);
    revalidatePath("/store-catalogue");
    revalidatePath(`/store-catalogue/${record.id}`);
    return {
      ok: true,
      message: wasPublished ? "Show on website is off — the listing is unpublished." : "Show on website is off.",
    };
  });
}

export async function setItemWebsiteIntentFromPanelAction(
  itemId: string,
  on: boolean,
  confirmedKind: string | null = null,
): Promise<FormState> {
  return setItemWebsiteIntent(itemId, on, "panel", confirmedKind);
}

export async function setItemWebsiteIntentFromListAction(
  itemId: string,
  on: boolean,
  confirmedKind: string | null = null,
): Promise<FormState> {
  return setItemWebsiteIntent(itemId, on, "list", confirmedKind);
}

/** Possible duplicates (auto-Item plan §2): keep both — records the pair review. */
export async function keepDuplicatePairAction(form: FormData): Promise<void> {
  await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    await reviewDuplicatePair(str(form, "hostItemId"), str(form, "otherItemId"), "keep-both", user.id);
    revalidatePath("/items/duplicates");
    return { ok: true };
  });
}

/** Possible duplicates (§2): deactivate the duplicate, then record the pair review. */
export async function deactivateDuplicateItemAction(form: FormData): Promise<void> {
  await runAction(async () => {
    const user = await requireActionPermission("edit_data");
    const hostItemId = str(form, "hostItemId");
    const otherItemId = str(form, "otherItemId");
    await setItemActive(str(form, "itemId"), false, user.id);
    await reviewDuplicatePair(hostItemId, otherItemId, "deactivated", user.id);
    revalidatePath("/items/duplicates");
    revalidatePath("/items");
    return { ok: true };
  });
}
