// Turns known rule errors thrown by services into a form message.

import { ForbiddenError } from "./auth/current-user";
import { DocRuleError } from "./documents/common";
import { CompanyRuleError } from "./services/companies";
import { BusinessRuleError } from "./services/businesses";
import { ItemRuleError } from "./services/items";
import { WithholdingRuleError } from "./services/withholding";
import { UserRuleError } from "./services/users";
import { SettingsConflictError } from "./settings/service";
import { CatalogueRuleError } from "./store-catalogue/errors";
import { SESSION_EXPIRED_MESSAGE, type FormState } from "./validation/forms";

/**
 * The destination of a Next redirect error, or null when `e` is not one.
 * Mirrors Next's own digest parsing (next/dist/client/components/redirect-error).
 */
function redirectDestination(e: unknown): string | null {
  if (typeof e !== "object" || e === null || !("digest" in e) || typeof (e as { digest: unknown }).digest !== "string") return null;
  const digest = ((e as { digest: string }).digest).split(";");
  if (digest[0] !== "NEXT_REDIRECT") return null;
  return digest.slice(2, -2).join(";");
}

export async function runAction(fn: () => Promise<FormState>, values?: Record<string, string>): Promise<FormState> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CompanyRuleError || e instanceof DocRuleError || e instanceof WithholdingRuleError || e instanceof ItemRuleError || e instanceof BusinessRuleError || e instanceof CatalogueRuleError) {
      const fieldErrors = e instanceof DocRuleError && e.fields ? e.fields : e.field ? { [e.field]: e.message } : undefined;
      return fieldErrors ? { values, fieldErrors, message: e.message } : { values, message: e.message };
    }
    if (e instanceof ForbiddenError || e instanceof UserRuleError || e instanceof SettingsConflictError) {
      return { values, message: e.message };
    }
    // Finding 1355: a signed-out form save used to ride the auth guard's
    // redirect to a bare sign-in page — refused correctly, but with no
    // explanation, and the navigation threw away what the user had typed.
    // Convert ONLY that redirect into a form state: every redirect to /login
    // thrown inside an action is the signed-out guard (success redirects go
    // to the saved record and still rethrow). The form stays mounted, keeps
    // its entries, and the state flag raises the app-level session banner.
    const destination = redirectDestination(e);
    if (destination === "/login" || destination?.startsWith("/login?")) {
      return { values, sessionExpired: true, message: SESSION_EXPIRED_MESSAGE };
    }
    throw e;
  }
}
