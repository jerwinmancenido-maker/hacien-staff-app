/**
 * Data model for the Documents section's spec-rendered Business
 * documents card (Settings PR 10) — the pure builder the settings
 * page hands SettingsForm alongside the card's spec (the
 * tax-model.ts precedent from PR 5).
 *
 * The shape is the renderer's, not the store's: the stored value
 * under the root its spec binds. Posted names never come from the
 * model — they compose from the spec's field names. (The section's
 * other card, Numbering, is a bespoke host with a spec of record —
 * it builds no model.)
 */

import type { Settings } from "@/lib/settings/schema";

export function documentsModel(documents: Settings["documents"]): Record<string, unknown> {
  return { documents: { ...documents } };
}
