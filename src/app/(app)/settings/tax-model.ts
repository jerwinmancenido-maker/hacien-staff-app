/**
 * Data model for the Tax section's spec-rendered Tax year card
 * (Settings PR 5) — the pure builder the settings page hands
 * SettingsForm alongside the card's spec (the company-model.ts
 * precedent from PR 4).
 *
 * The shape is the renderer's, not the store's: the method-by-year
 * selects bind one value per visible year, resolved through
 * incomeTaxMethodForYear exactly as the conventional field array
 * resolved them, and the holidays bind as the formatted lines text.
 * Posted names never come from the model — they compose from the
 * spec's field names and the FieldGroup root.
 */

import type { Settings } from "@/lib/settings/schema";
import { formatHolidayLines } from "@/lib/tax/holidays";
import { incomeTaxMethodForYear } from "@/lib/tax/income-tax-method";

export function taxYearModel(
  taxYear: Settings["taxYear"],
  methodYears: number[],
): Record<string, unknown> {
  const methodByYear: Record<string, string> = {};
  for (const y of methodYears) {
    methodByYear[String(y)] = incomeTaxMethodForYear(taxYear, y);
  }
  return {
    taxYear: {
      year: taxYear.year,
      booksType: taxYear.booksType ?? "",
      isVatRegistered: taxYear.isVatRegistered,
      nonVatLimit: taxYear.nonVatLimit,
      warnFirstPct: taxYear.warnFirstPct,
      warnSecondPct: taxYear.warnSecondPct,
      holidays: formatHolidayLines(taxYear.holidays ?? []),
      methodByYear,
    },
  };
}
