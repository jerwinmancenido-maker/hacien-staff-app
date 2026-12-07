"use client";

// The Specs card on the catalogue edit page (PR 4; catalogue plan
// §3.5/§4.3): the ordered key/value rows the store renders as its
// spec table. A row may be flagged a highlight (at most 4 per
// record — the service refuses a fifth); highlights are the bullet
// points the store and the chat cards lead with. Every write goes
// through a server action into the PR 1 service, so the
// published-record scrub and the child-row audit apply; refusals
// come back as plain-words messages here.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormAction, signalSessionExpired } from "@/components/useFormAction";
import { Field } from "@/components/Field";
import type { FormState } from "@/lib/validation/forms";
import {
  deleteCatalogueSpecAction,
  moveCatalogueSpecAction,
  saveCatalogueSpecAction,
} from "@/app/(app)/store-catalogue/actions";

export type CatalogueSpecView = {
  id: string;
  label: string;
  value: string;
  sortOrder: number;
  isHighlight: boolean;
};

function SpecActionButton({
  label,
  className = "btn btn-secondary",
  confirmText,
  run,
}: {
  label: string;
  className?: string;
  confirmText?: string;
  run: () => Promise<FormState>;
}) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);
  async function onClick() {
    if (confirmText && !window.confirm(confirmText)) return;
    setPending(true);
    const res = await run();
    signalSessionExpired(res);
    setPending(false);
    setState(res);
    if (res.ok) router.refresh();
  }
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button type="button" className={className} onClick={onClick} disabled={pending}>
        {pending ? "Working…" : label}
      </button>
      {state.message && (
        <span role={state.ok ? "status" : "alert"} className="small" style={state.ok ? undefined : { color: "var(--red)" }}>
          {state.message}
        </span>
      )}
    </span>
  );
}

function SpecForm({
  recordId,
  spec,
  submitLabel,
}: {
  recordId: string;
  spec: CatalogueSpecView | null;
  submitLabel: string;
}) {
  const action = saveCatalogueSpecAction.bind(null, recordId, spec?.id ?? null);
  const { state, pending, onSubmit, formRef } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate>
      <div className="form-grid">
        <Field label="Label" name="label" error={e.label}>
          <input name="label" defaultValue={spec?.label ?? ""} maxLength={120} placeholder="e.g. Print speed" />
        </Field>
        <Field label="Value" name="value" error={e.value}>
          <input name="value" defaultValue={spec?.value ?? ""} maxLength={300} placeholder="e.g. 40 pages per minute" />
        </Field>
        <Field label="Highlight" name="isHighlight" error={e.isHighlight} hint="Highlights lead the store page as bullet points. At most 4 per listing.">
          <label className="check">
            <input type="checkbox" name="isHighlight" value="1" defaultChecked={spec?.isHighlight ?? false} /> Show as a highlight
          </label>
        </Field>
      </div>
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Saving…" : submitLabel}
      </button>
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status" style={{ marginTop: 8 }}>
          {state.message}
        </div>
      )}
    </form>
  );
}

export function CatalogueSpecs({ recordId, specs, canEdit }: { recordId: string; specs: CatalogueSpecView[]; canEdit: boolean }) {
  const ordered = [...specs].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const highlightCount = ordered.filter((s) => s.isHighlight).length;
  return (
    <div>
      <h2>Specs</h2>
      <p className="small faint">
        The store shows these rows in order as the product&rsquo;s spec table. {highlightCount} of at most 4 rows are highlights —
        the bullet points the store page and chat cards lead with.
      </p>
      {ordered.length === 0 ? (
        <p className="small faint">No specs yet. Add the facts a buyer checks first — written fresh here, never copied from the internal item details.</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {ordered.map((spec, i) => (
            <div key={spec.id} style={{ borderTop: i === 0 ? undefined : "1px solid var(--border, #ddd)", paddingTop: i === 0 ? 0 : 12 }}>
              <p className="small" style={{ marginTop: 0 }}>
                <strong>
                  {i + 1}. {spec.label}
                </strong>{" "}
                — {spec.value}
                {spec.isHighlight && (
                  <>
                    {" "}
                    <span className="chip">Highlight</span>
                  </>
                )}
              </p>
              {canEdit && (
                <>
                  <SpecForm recordId={recordId} spec={spec} submitLabel="Save spec" />
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                    <SpecActionButton label="Move up" run={() => moveCatalogueSpecAction(recordId, spec.id, "up")} />
                    <SpecActionButton label="Move down" run={() => moveCatalogueSpecAction(recordId, spec.id, "down")} />
                    <SpecActionButton
                      label="Delete spec"
                      className="btn btn-danger"
                      confirmText={`Delete the “${spec.label}” spec?`}
                      run={() => deleteCatalogueSpecAction(recordId, spec.id)}
                    />
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {canEdit && (
        <div style={{ marginTop: 16 }}>
          <h3>Add a spec</h3>
          <SpecForm recordId={recordId} spec={null} submitLabel="Add spec" />
        </div>
      )}
    </div>
  );
}
