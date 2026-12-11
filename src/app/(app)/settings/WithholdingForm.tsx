"use client";

// Settings → Withholding: an editable table of rates. Saving asks first, then
// writes a new settings version. Rates are never deleted; untick "Active".
//
// PR 5 (D1 + O1): the table renders through the shared DataTable — the
// §6.2 CSS override that killed its scroll region is gone, so the wrap
// scrolls and the columns keep their natural widths again — and the
// card's save is the catalog StickySaveBar at its foot. Display and
// layout only: the rows state, the posted rows JSON, the save action
// and every rate value are exactly as before.

import { useCallback, useEffect, useRef, useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DataTable } from "@/components/DataTable";
import { StickySaveBar } from "@/lib/settings/catalog/components";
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

/**
 * The seed identity of the withholding rows: every field the form
 * seeds its state from, in a fixed order. Two renders carry the same
 * seed only when the rows themselves are identical — a new settings
 * version alone never changes it. (The print form's seed-hash key in
 * page.tsx is the same rule, hashed server-side; here the stringified
 * seed is compared directly.)
 */
export function withholdingRowsSeed(rows: readonly RateRow[]): string {
  return JSON.stringify(
    rows.map((r) => [r.id ?? "", r.code, r.label, r.lineKind, r.atcCode, r.ratePct, r.active, r.note]),
  );
}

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
  // Re-seed only when THIS card's own seed data changes: after its
  // own save the page re-renders with the saved rows (new ones now
  // have ids, rates re-formatted) — take them. A sibling card's save
  // bumps the page-global settings version but leaves these rows
  // identical, and must not discard unsaved edits here: keying this
  // re-seed to the version id did exactly that (PR-B census — the
  // last version-keyed re-seed in Settings; the presets form's
  // own-save re-seed and the print form's seed-hash key are the
  // same rule in their shapes).
  const [seenSeed, setSeenSeed] = useState(() => withholdingRowsSeed(initial));
  const seed = withholdingRowsSeed(initial);
  if (seenSeed !== seed) {
    setSeenSeed(seed);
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
  // The save bar's remount key counts THIS form's completed saves (the
  // SettingsForm mechanism): a completed save resets the bar's dirty
  // state; the page-global version id must not key it, or another
  // card's save would reset this bar over unsaved edits.
  const [saveCount, setSaveCount] = useState(0);
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !pending && state.ok) setSaveCount((c) => c + 1);
    wasPending.current = pending;
  }, [pending, state]);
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
        {state.message && (
          <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
            {state.message}
          </div>
        )}
        <input type="hidden" name="baseVersionId" value={versionId} />
        <input type="hidden" name="rows" value={JSON.stringify(rows)} />
        <DataTable
          label="Withholding rates"
          wrapClassName="edit-table withholding-settings-table"
          columns={[
            { key: "code", label: "Code", className: "col-code", sortable: false },
            { key: "label", label: "Label", className: "col-label", sortable: false },
            { key: "lineKind", label: "Applies to", className: "col-applies", sortable: false },
            { key: "atcCode", label: "ATC", className: "col-atc", sortable: false },
            { key: "ratePct", label: "Rate %", numeric: true, className: "col-rate", sortable: false },
            { key: "active", label: "Active", className: "col-active", sortable: false },
            { key: "note", label: "Note", className: "col-note", sortable: false },
          ]}
          rows={rows.map((r, i) => ({
            id: r.id ?? `new-${i}`,
            cells: {
              code: (
                <>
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
                </>
              ),
              label: (
                <input
                  aria-label="Label"
                  value={r.label}
                  onChange={(ev) => set(i, { label: ev.target.value })}
                  className="withholding-label-input"
                />
              ),
              lineKind: (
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
              ),
              atcCode: (
                <input
                  aria-label="ATC code"
                  value={r.atcCode}
                  onChange={(ev) => set(i, { atcCode: ev.target.value })}
                  placeholder="—"
                  className="withholding-atc-input"
                />
              ),
              ratePct: (
                <input
                  aria-label="Rate percent"
                  value={r.ratePct}
                  inputMode="decimal"
                  onChange={(ev) => set(i, { ratePct: ev.target.value })}
                  className="withholding-rate-input"
                />
              ),
              active: (
                <label className="check withholding-active-check">
                  <input
                    aria-label="Active"
                    type="checkbox"
                    checked={r.active}
                    onChange={(ev) => set(i, { active: ev.target.checked })}
                  />
                </label>
              ),
              note: (
                <textarea
                  aria-label="Note"
                  className="withholding-note-input"
                  rows={2}
                  value={r.note}
                  onChange={(ev) => set(i, { note: ev.target.value })}
                />
              ),
            },
          }))}
        />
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
        <StickySaveBar key={String(saveCount)} scopeLabel="Saves Withholding rates only" busy={pending} />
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
