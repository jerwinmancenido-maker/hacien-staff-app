import type { z } from "zod";
import type { ReleasedNumberStatus } from "../billing/booklet";

export type FieldErrors = Record<string, string>;

/** Shown when a save is refused because the session expired (finding 1355). */
export const SESSION_EXPIRED_MESSAGE = "Your session expired, so this was not saved.";

/** State returned by form server actions and read by useActionState. */
export type FormState = {
  ok?: boolean;
  message?: string;
  /** Soft warning: nothing was saved; the form shows it with a confirm-to-proceed path. */
  warning?: string;
  /** Switch-style confirmation: nothing was changed; the control re-asks with this confirm kind and resubmits confirmed. */
  confirmKind?: string;
  /** Session-expired refusal (finding 1355): nothing was saved; the app shows the session banner. */
  sessionExpired?: boolean;
  /**
   * Booklet claim release (PR-H): the classification of the released
   * number, computed inside the release transaction. The form renders
   * the matching success sentence; absent on every other action.
   */
  releasedNumberStatus?: ReleasedNumberStatus;
  fieldErrors?: FieldErrors;
  /** Echo of what the user typed, so the form keeps it after an error. */
  values?: Record<string, string>;
};

export function str(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
}

export function bool(form: FormData, key: string): boolean {
  const v = form.get(key);
  return v === "on" || v === "true" || v === "yes";
}

export function formValues(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string" && !k.startsWith("$")) out[k] = v;
  return out;
}

export function zodFieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    out[key] ??= issue.message;
  }
  return out;
}

/** Trimmed string, empty → null. */
export function emptyToNull(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t ? t : null;
}
