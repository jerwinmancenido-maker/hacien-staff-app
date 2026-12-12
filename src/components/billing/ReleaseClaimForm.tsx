"use client";

import { useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { releaseBookletSerialClaimAction } from "@/app/(app)/billing/actions";
import { Modal } from "@/components/docs/Dialogs";
import { releasedNumberStatusText, type BookletType } from "@/lib/billing/booklet";

export function ReleaseClaimForm({
  type,
  typeName,
}: {
  type: BookletType;
  typeName: string;
}) {
  const [open, setOpen] = useState(false);
  const { state, pending, submit } = useFormAction(releaseBookletSerialClaimAction);
  const e = state.fieldErrors ?? {};

  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>
        Release claim
      </button>
      {open && (
        <Modal title={`Release ${typeName} booklet claim`} onClose={() => setOpen(false)} labelId="release-claim-modal">
          <form
            noValidate
            onSubmit={(ev) => {
              ev.preventDefault();
              submit(ev.currentTarget);
            }}
          >
            {state.message && (
              <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
                {state.message}
              </div>
            )}
            {state.ok && state.releasedNumberStatus && (
              <p className="faint">{releasedNumberStatusText(state.releasedNumberStatus)}</p>
            )}
            <p className="faint small">
              For a serial whose document was deleted but whose claim stayed behind. Release is refused
              while a document or an active spoiled record still holds the number.
            </p>
            <input type="hidden" name="type" value={type} />
            <div className="form-grid">
              <div className={`field${e.number ? " has-error" : ""}`}>
                <label htmlFor="release-number">Booklet serial number</label>
                <input id="release-number" name="number" type="number" required />
                <span className="hint faint small">Serial number printed on the physical booklet.</span>
                {e.number && <div className="error">{e.number}</div>}
              </div>
              <div className={`field full${e.reason ? " has-error" : ""}`}>
                <label htmlFor="release-reason">Reason (required)</label>
                <textarea
                  id="release-reason"
                  name="reason"
                  rows={2}
                  placeholder="e.g. Billing was deleted; claim left behind by mistake"
                  required
                />
                {e.reason && <div className="error">{e.reason}</div>}
              </div>
            </div>
            <div className="form-actions" style={{ marginTop: 16 }}>
              <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
                {pending ? "Releasing…" : "Release claim"}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
