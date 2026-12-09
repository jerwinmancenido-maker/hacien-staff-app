/**
 * Data models for the Quote terms section's spec-rendered cards
 * (Settings PR 8) — the pure builders the settings page hands
 * SettingsForm alongside each card's spec (the tax-model.ts precedent
 * from PR 5).
 *
 * The shape is the renderer's, not the store's: each card's stored
 * values under the root its spec binds. Posted names never come from
 * the model — they compose from the spec's field names. The Lists
 * card's paymentTermPresets payload is not modelled either: the host
 * posts it as a hidden preservation input (SettingsForm's
 * hiddenFields), exactly as the conventional form posted it.
 */

import type { Settings } from "@/lib/settings/schema";

export function approvalModel(approval: Settings["approval"]): Record<string, unknown> {
  return {
    approval: {
      marginBelowPct: approval.marginBelowPct,
      totalAbove: approval.totalAbove,
      poTotalAbove: approval.poTotalAbove,
    },
  };
}

export function listsModel(lists: Settings["lists"]): Record<string, unknown> {
  return {
    lists: {
      paymentTerms: lists.paymentTerms,
      contactRoles: lists.contactRoles,
    },
  };
}
