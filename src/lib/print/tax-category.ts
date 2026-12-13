// The tax-category tripwire (tax-category-setting plan section 4.7):
// while the company category is VAT-registered but any category-bearing
// prose still asserts Non-VAT, staff must see that state at every
// issuance surface. The prose texts are lawyer-governed and change only
// through the gated wording pass (Jerwin's approval + legal/CPA
// verification, BIR-WORDING.md) — never by a settings flip — so between
// a flip and the pass, documents are self-contradicting, and this
// module is the standing signal. Warning only, never a block. The check
// reads the CURRENT settings state, so it stands regardless of how a
// flip was written.

import { getSettingsSnapshot } from "@/lib/settings";
import type { Settings } from "@/lib/settings/schema";
import { BILLING_DISCLAIMER, PACKING_LIST_DISCLAIMER } from "./tax-wording";
import { FALLBACK_TERMS_WORDING } from "./terms-block";

/** The one tripwire copy, shown verbatim on every surface. */
export const TAX_CATEGORY_TRIPWIRE_WARNING =
  "Tax category warning: the company tax category is set to VAT-registered, but the billing disclaimer, the packing-list disclaimer and the quotation terms still say Non-VAT. Those texts are lawyer-governed and change only through the gated wording pass (Jerwin's approval + legal/CPA verification). Documents issued meanwhile still carry the old wording.";

/** The section 4.9 fence copy for the tax-year save confirmation. */
export const TAX_CATEGORY_CONFIRM_BODY =
  "Changing the tax category changes the company's internal tax posture and the registration label on customer prints right away — new documents carry the new label, and billing-class reprints follow the current settings. The disclaimer and terms texts still say Non-VAT: they change only through the gated wording pass (Jerwin's approval + legal/CPA verification), which is owed before VAT-category documents are issued to customers. Until that pass lands (deployed), the tripwire warning will stand on Settings and on the affected print screens.";

/**
 * The pinned match set (section 4.7): the three settings wording
 * fields AND their three code copies. Case-insensitive "non-vat" —
 * the texts assert the category in different cases ("Non-VAT" in the
 * disclaimers, "NON-VAT registered" in the Terms). A settings-only
 * tidy-up cannot clear the tripwire while a code constant still
 * asserts the old category; only the gated pass, deployed, clears
 * every limb.
 */
export function taxCategoryTripwireActive(settings: Settings): boolean {
  if (!settings.taxYear.isVatRegistered) return false;
  const texts = [
    settings.wording.billingDisclaimer,
    settings.wording.packingListDisclaimer,
    settings.wording.termsPoint1Body,
    BILLING_DISCLAIMER,
    PACKING_LIST_DISCLAIMER,
    FALLBACK_TERMS_WORDING.termsPoint1Body,
  ];
  return texts.some((t) => t.toLowerCase().includes("non-vat"));
}

/** The tripwire warning for the CURRENT settings, or null when it does not stand. */
export async function currentTaxCategoryWarning(): Promise<string | null> {
  const snap = await getSettingsSnapshot();
  return taxCategoryTripwireActive(snap.settings) ? TAX_CATEGORY_TRIPWIRE_WARNING : null;
}
