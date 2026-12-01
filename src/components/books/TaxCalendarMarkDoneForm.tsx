"use client";

import { useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { markTaxCalendarDoneAction, undoTaxCalendarDoneAction } from "@/app/(app)/books/tax/calendar/actions";

/** Mark-as-done is a staff note only — not a filing. */
export function TaxCalendarMarkDoneForm({
  occurrenceKey,
  dueYmd,
  defaultDoneDate,
  markedDone,
  doneDateYmd,
  doneNote,
  referenceNo = null,
  secondary = false,
}: {
  occurrenceKey: string;
  dueYmd: string | null;
  defaultDoneDate: string;
  markedDone: boolean;
  doneDateYmd: string | null;
  doneNote: string | null;
  /** When set, this row is an Admin income-tax filing — note Undo is blocked. */
  referenceNo?: string | null;
  /** Outline style (e.g. does-not-apply rows) so opacity fade does not look disabled. */
  secondary?: boolean;
}) {
  const mark = useFormAction(markTaxCalendarDoneAction);
  const undo = useFormAction(undoTaxCalendarDoneAction);
  const [open, setOpen] = useState(false);
  // F8 rider: Undo used to apply instantly — ask first.
  const [confirmUndo, setConfirmUndo] = useState(false);
  const openBtnClass = secondary ? "btn btn-secondary btn-sm" : "btn btn-sm";
  const isFiled = Boolean(referenceNo?.trim());

  if (markedDone) {
    return (
      <div className="stack" style={{ gap: 6 }}>
        <div className="small">
          {isFiled ? "Filed" : "Done"}{" "}
          {doneDateYmd ? <span className="tax-cal-done-date">{doneDateYmd}</span> : null}
          {isFiled && referenceNo ? ` — ref ${referenceNo}` : doneNote ? ` — ${doneNote}` : ""}
        </div>
        {isFiled ? (
          <p className="faint small" style={{ margin: 0 }}>
            Undo from Home (Admin) with a reason — records stay in the audit log.
          </p>
        ) : confirmUndo ? (
          <form
            noValidate
            onSubmit={(ev) => {
              ev.preventDefault();
              undo.submit(ev.currentTarget);
            }}
          >
            <input type="hidden" name="occurrenceKey" value={occurrenceKey} />
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span className="small">Undo this note?</span>
              <button className="btn btn-secondary btn-sm" type="submit" disabled={undo.pending}>
                {undo.pending ? "Undoing…" : "Yes, undo"}
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setConfirmUndo(false)}
                disabled={undo.pending}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button className="btn btn-secondary btn-sm" type="button" onClick={() => setConfirmUndo(true)}>
            Undo
          </button>
        )}
        {undo.state.message ? (
          <div className={undo.state.ok ? "alert ok" : "alert error"} role="status">
            {undo.state.message}
          </div>
        ) : null}
      </div>
    );
  }

  if (!open) {
    return (
      <button className={openBtnClass} type="button" onClick={() => setOpen(true)}>
        Mark as done
      </button>
    );
  }

  return (
    <form
      noValidate
      className="stack"
      style={{ gap: 6 }}
      onSubmit={(ev) => {
        ev.preventDefault();
        mark.submit(ev.currentTarget);
      }}
    >
      <input type="hidden" name="occurrenceKey" value={occurrenceKey} />
      <input type="hidden" name="dueYmd" value={dueYmd ?? ""} />
      <label className="small">
        Done date
        <input name="doneDate" type="date" required defaultValue={mark.state.values?.doneDate ?? defaultDoneDate} />
      </label>
      {mark.state.fieldErrors?.doneDate ? (
        <div className="field-error">{mark.state.fieldErrors.doneDate}</div>
      ) : null}
      <label className="small">
        Note (optional)
        <input name="note" type="text" maxLength={2000} defaultValue={mark.state.values?.note ?? ""} />
      </label>
      <p className="faint small" style={{ margin: 0 }}>
        Staff note only — not a filing. Saved with an audit log; can be undone.
      </p>
      {mark.state.message ? (
        <div className={mark.state.ok ? "alert ok" : "alert error"} role="status">
          {mark.state.message}
        </div>
      ) : null}
      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn btn-primary btn-sm" type="submit" disabled={mark.pending} aria-busy={mark.pending || undefined}>
          {mark.pending ? "Saving…" : "Save note"}
        </button>
        <button className="btn btn-sm" type="button" onClick={() => setOpen(false)} disabled={mark.pending}>
          Cancel
        </button>
      </div>
    </form>
  );
}
