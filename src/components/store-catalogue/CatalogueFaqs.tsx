"use client";

// The FAQ card on the catalogue edit page (detail plan §5.4; E3):
// the ordered question/answer rows the store renders as the
// product's FAQ section. FAQs are product-specific — they may not
// restate the standing warranty/delivery lines (those live on the
// policy pages; §7.3's anti-duplication rule). Every write goes
// through a server action into the PR 1 service, so the
// published-record scrub and the §3.7 child-row audit apply;
// refusals come back as plain-words messages here.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormAction, signalSessionExpired } from "@/components/useFormAction";
import { Field } from "@/components/Field";
import type { FormState } from "@/lib/validation/forms";
import {
  deleteCatalogueFaqAction,
  moveCatalogueFaqAction,
  saveCatalogueFaqAction,
} from "@/app/(app)/store-catalogue/actions";

export type CatalogueFaqView = {
  id: string;
  question: string;
  answer: string;
  sortOrder: number;
};

function FaqActionButton({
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

function FaqForm({
  recordId,
  faq,
  submitLabel,
}: {
  recordId: string;
  faq: CatalogueFaqView | null;
  submitLabel: string;
}) {
  const action = saveCatalogueFaqAction.bind(null, recordId, faq?.id ?? null);
  const { state, pending, onSubmit, formRef } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate>
      <div className="form-grid">
        <Field label="Question" name="question" error={e.question}>
          <input name="question" defaultValue={faq?.question ?? ""} maxLength={300} placeholder="e.g. Is installation included?" />
        </Field>
        <Field label="Answer" name="answer" error={e.answer} full>
          <textarea name="answer" defaultValue={faq?.answer ?? ""} rows={3} maxLength={2000} placeholder="Answer for this product only, in HACIEN's own words." />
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

export function CatalogueFaqs({
  recordId,
  faqs,
  canEdit,
  cleanupOnly = false,
}: {
  recordId: string;
  faqs: CatalogueFaqView[];
  canEdit: boolean;
  // Plans never carry FAQs (the service refuses the writes); a plan
  // that still holds rows from before that rule is shown this card in
  // cleanup mode — delete-only — so the rows can always be shed.
  cleanupOnly?: boolean;
}) {
  const ordered = [...faqs].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  return (
    <div>
      <h2>FAQs</h2>
      {cleanupOnly ? (
        <p className="small faint">
          This plan carries FAQ rows left over from before plans stopped carrying them. Plans are never shown on the
          store, so these rows are never used — delete them to clean up. Until they are gone, they can hold back other
          saves on this record.
        </p>
      ) : (
        <p className="small faint">
          The store shows these in order under “Questions about this product”. Keep them about this product only — never
          restate the warranty or delivery lines; those live on the policy pages, and the product page already shows them.
        </p>
      )}
      {ordered.length === 0 ? (
        <p className="small faint">No FAQs yet. Add the questions buyers actually ask about this product.</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {ordered.map((faq, i) => (
            <div key={faq.id} style={{ borderTop: i === 0 ? undefined : "1px solid var(--border, #ddd)", paddingTop: i === 0 ? 0 : 12 }}>
              <p className="small" style={{ marginTop: 0 }}>
                <strong>
                  {i + 1}. {faq.question}
                </strong>
              </p>
              <p className="small" style={{ whiteSpace: "pre-wrap" }}>
                {faq.answer}
              </p>
              {canEdit && !cleanupOnly && (
                <>
                  <FaqForm recordId={recordId} faq={faq} submitLabel="Save FAQ" />
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                    <FaqActionButton label="Move up" run={() => moveCatalogueFaqAction(recordId, faq.id, "up")} />
                    <FaqActionButton label="Move down" run={() => moveCatalogueFaqAction(recordId, faq.id, "down")} />
                    <FaqActionButton
                      label="Delete FAQ"
                      className="btn btn-danger"
                      confirmText={`Delete the FAQ “${faq.question}”?`}
                      run={() => deleteCatalogueFaqAction(recordId, faq.id)}
                    />
                  </div>
                </>
              )}
              {canEdit && cleanupOnly && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                  <FaqActionButton
                    label="Delete FAQ"
                    className="btn btn-danger"
                    confirmText={`Delete the FAQ “${faq.question}”?`}
                    run={() => deleteCatalogueFaqAction(recordId, faq.id)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {canEdit && !cleanupOnly && (
        <div style={{ marginTop: 16 }}>
          <h3>Add an FAQ</h3>
          <FaqForm recordId={recordId} faq={null} submitLabel="Add FAQ" />
        </div>
      )}
    </div>
  );
}
