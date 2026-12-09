/**
 * Data model for the booklet section's spec-rendered Invoice booklet
 * card (Settings PR 6) — the pure builder the settings page hands
 * SettingsForm alongside the card's spec (the tax-model.ts precedent
 * from PR 5).
 *
 * The shape is the renderer's, not the store's: each receipt group
 * resolves through exactly the fallbacks the conventional field array
 * in page.tsx applied — the Sales Invoice group's series fields fall
 * back to the legacy top-level values while DR/CR default to 1/500,
 * counts default to 10 booklets / 50 sets, and the NON-VAT mark
 * defaults on. Posted names never come from the model — they compose
 * from the spec's field names and the FieldGroup roots.
 */

import type { Settings } from "@/lib/settings/schema";

type BookletGroup = Settings["invoiceBooklet"]["salesInvoice"];

function groupModel(
  group: BookletGroup | undefined,
  seriesFallback: { from: number; to: number },
): BookletGroup {
  return {
    atpNo: group?.atpNo ?? "",
    atpDate: group?.atpDate ?? "",
    printer: group?.printer ?? "",
    seriesFrom: group?.seriesFrom ?? seriesFallback.from,
    seriesTo: group?.seriesTo ?? seriesFallback.to,
    bookletCount: group?.bookletCount ?? 10,
    setsPerBooklet: group?.setsPerBooklet ?? 50,
    isNonVat: group?.isNonVat ?? true,
  };
}

/** Collections (PR 10): the stored collections section, verbatim. */
export function collectionsModel(collections: Settings["collections"]): Record<string, unknown> {
  return { collections: { ...collections } };
}

export function bookletModel(booklet: Settings["invoiceBooklet"]): Record<string, unknown> {
  return {
    booklet: {
      salesInvoice: groupModel(booklet.salesInvoice, {
        from: booklet.seriesFrom,
        to: booklet.seriesTo,
      }),
      deliveryReceipt: groupModel(booklet.deliveryReceipt, { from: 1, to: 500 }),
      collectionReceipt: groupModel(booklet.collectionReceipt, { from: 1, to: 500 }),
    },
  };
}
