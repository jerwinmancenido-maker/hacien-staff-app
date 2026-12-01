"use client";

// Settings → Withholding: an editable table of rates. Saving asks first, then
// writes a new settings version. Rates are never deleted; untick "Active".

import { useCallback, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LINE_KIND_LABELS, WITHHOLDING_LINE_KINDS } from "@/lib/validation/withholding";
import type { FormState } from "@/lib/validation/forms";

export type RateRow = {
  id?: string;
  code: string;
  label: string;
  lineKind: string;
  atcCode: string;
  ratePct: string;
  active: boolean;
  note: string;
};

export function WithholdingForm({
  rows: initial,
  versionId,
  action,
}: {
  rows: RateRow[];
  versionId: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
}) {
  const { state, pending, submit, formRef: trackFormRef } = useFormAction(action);
  const [rows, setRows] = useState<RateRow[]>(initial);
  // After a save the page re-renders with the saved rows (new ones now have ids): take them.
  const [seenVersion, setSeenVersion] = useState(versionId);
  if (seenVersion !== versionId) {
    setSeenVersion(versionId);
    setRows(initial);
  }
  const [confirming, setConfirming] = useState(false);
  const [formEl, setFormEl] = useState<HTMLFormElement | null>(null);
  // #52: one element, two refs — the formEl state setter plus the
  // unsaved-changes tracker returned by useFormAction.
  const setTrackedFormEl = useCallback(
    (el: HTMLFormElement | null) => {
      setFormEl(el);
      trackFormRef(el);
    },
    [trackFormRef],
  );
  const e = state.fieldErrors ?? {};
  const set = (i: number, patch: Partial<RateRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const rowError = (i: number) =>
    ["code", "label", "lineKind", "atcCode", "ratePct", "note"].map((f) => e[`${i}.${f}`]).find(Boolean);

  return (
    <div className="card settings-section">
      <h2 className="settings-section-title">Withholding rates</h2>
      <div className="settings-notice" role="note">
        <b>Rates must be verified with BIR / accountant.</b> These are examples only. Changes apply to new quotes; existing quotes keep the
        rates they were made with.
      </div>
      <form
        ref={setTrackedFormEl}
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          setConfirming(true);
        }}
      >
        <div className="edit-topbar">
          <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
            {pending ? "Saving…" : "Save changes"}
          </button>
        </div>
        {state.message && (
          <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
            {state.message}
          </div>
        )}
        <input type="hidden" name="baseVersionId" value={versionId} />
        <input type="hidden" name="rows" value={JSON.stringify(rows)} />
        <div className="table-wrap edit-table withholding-settings-table">
          <table className="list">
            <thead>
              <tr>
                <th className="col-code">Code</th>
                <th className="col-label">Label</th>
                <th className="col-applies">Applies to</th>
                <th className="col-atc">ATC</th>
                <th className="col-rate num">Rate %</th>
                <th className="col-active">Active</th>
                <th className="col-note">Note</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id ?? `new-${i}`}>
                  <td className="col-code" data-label="Code">
                    <input
                      aria-label="Code"
                      value={r.code}
                      readOnly={!!r.id}
                      onChange={(ev) => set(i, { code: ev.target.value.toUpperCase() })}
                      className="withholding-code-input"
                    />
                    {rowError(i) && (
                      <div className="error small" role="alert">
                        {rowError(i)}
                      </div>
                    )}
                  </td>
                  <td className="col-label" data-label="Label">
                    <input
                      aria-label="Label"
                      value={r.label}
                      onChange={(ev) => set(i, { label: ev.target.value })}
                      className="withholding-label-input"
                    />
                  </td>
                  <td className="col-applies" data-label="Applies to">
                    <select
                      aria-label="Applies to"
                      className="withholding-applies-select"
                      value={r.lineKind}
                      onChange={(ev) => set(i, { lineKind: ev.target.value })}
                    >
                      {WITHHOLDING_LINE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {LINE_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="col-atc" data-label="ATC">
                    <input
                      aria-label="ATC code"
                      value={r.atcCode}
                      onChange={(ev) => set(i, { atcCode: ev.target.value })}
                      placeholder="—"
                      className="withholding-atc-input"
                    />
                  </td>
                  <td className="col-rate num" data-label="Rate %">
                    <input
                      aria-label="Rate percent"
                      value={r.ratePct}
                      inputMode="decimal"
                      onChange={(ev) => set(i, { ratePct: ev.target.value })}
                      className="withholding-rate-input"
                    />
                  </td>
                  <td className="col-active" data-label="Active">
                    <label className="check withholding-active-check">
                      <input
                        aria-label="Active"
                        type="checkbox"
                        checked={r.active}
                        onChange={(ev) => set(i, { active: ev.target.checked })}
                      />
                    </label>
                  </td>
                  <td className="col-note" data-label="Note">
                    <textarea
                      aria-label="Note"
                      className="withholding-note-input"
                      rows={2}
                      value={r.note}
                      onChange={(ev) => set(i, { note: ev.target.value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="form-actions settings-form-actions">
          <span className="small faint settings-form-footnote">Rates can&apos;t be deleted; untick Active to stop offering one.</span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setRows((rs) => [...rs, { code: "", label: "", lineKind: "GOODS", atcCode: "", ratePct: "", active: true, note: "verify with BIR" }])}
          >
            Add rate
          </button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        title="Change withholding rates?"
        body="This saves a new settings version. Quotes already made keep the old rates."
        confirmLabel="Save changes"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          if (formEl) submit(formEl);
        }}
      />
    </div>
  );
}
