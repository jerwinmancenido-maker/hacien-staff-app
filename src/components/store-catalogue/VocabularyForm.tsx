"use client";

// Category vocabulary editor (catalogue plan §4.5 / §3.7): one slug per
// line over the versioned settings store. The form carries the rendered
// snapshot's baseVersionId; if any settings save lands in between, the
// save refuses with the settings conflict message — "Settings were
// changed by someone else. Reload the page and try again." — which is
// the editor's reload-and-retry state, never a silent overwrite.
// Adding a slug makes matching records gate-clean; retiring one means
// records carrying it can no longer publish until they are re-categorised.

import { useFormAction } from "@/components/useFormAction";
import { Field } from "@/components/Field";
import type { FormState } from "@/lib/validation/forms";

export function VocabularyForm({
  slugs,
  baseVersionId,
  action,
  canEditVocabulary,
}: {
  slugs: string[];
  baseVersionId: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  canEditVocabulary: boolean;
}) {
  const { state, pending, onSubmit, formRef } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  const conflict = state.message?.includes("Reload the page and try again") ?? false;

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate>
      <input type="hidden" name="baseVersionId" value={baseVersionId} />
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
          {state.message}
          {conflict && (
            <>
              {" "}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
                Reload the page
              </button>
            </>
          )}
        </div>
      )}
      <fieldset disabled={!canEditVocabulary} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="form-grid">
          <Field
            label="Category slugs"
            name="vocabulary"
            error={e.vocabulary}
            full
            hint="One slug per line (lowercase letters, numbers and single hyphens). Add a line to allow a category; remove a line to retire it — records still carrying a retired slug cannot publish until they are re-categorised."
          >
            <textarea
              id="vocabulary"
              name="vocabulary"
              rows={Math.max(6, slugs.length + 2)}
              defaultValue={slugs.join("\n")}
              placeholder={"software\nnetworking\nperipherals"}
            />
          </Field>
        </div>
        {canEditVocabulary && (
          <div className="form-actions">
            <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
              {pending ? "Saving…" : "Save category list"}
            </button>
          </div>
        )}
      </fieldset>
      {!canEditVocabulary && (
        <p className="small faint">Only an Approver can edit the category list — it is the reference data for a blocking publication gate.</p>
      )}
    </form>
  );
}
