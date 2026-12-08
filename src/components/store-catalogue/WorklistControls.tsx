"use client";

// Worklist controls (detail plan §4): per-draft disposition — ignore
// with a reason, or bring back — plus the bulk-dismiss form that
// ignores many ticked drafts with one reason. The default worklist
// view excludes ignored drafts; this component renders inside that
// view, so ignoring a row removes it on refresh.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormAction } from "@/components/useFormAction";
import type { FormState } from "@/lib/validation/forms";
import { signalSessionExpired } from "@/components/useFormAction";
import {
  bulkDismissCatalogueAction,
  setCatalogueDispositionAction,
} from "@/app/(app)/store-catalogue/actions";

export function DispositionButton({ id, ignored }: { id: string; ignored: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);

  async function onClick() {
    let reason = "";
    if (!ignored) {
      reason = window.prompt("Reason for ignoring this draft (shown on the worklist):") ?? "";
      if (!reason.trim()) return;
    }
    setPending(true);
    const res = await setCatalogueDispositionAction(id, !ignored, reason);
    signalSessionExpired(res);
    setPending(false);
    setState(res);
    if (res.ok) router.refresh();
  }

  return (
    <span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onClick} disabled={pending}>
        {pending ? "Working…" : ignored ? "Bring back" : "Ignore"}
      </button>
      {state.message && !state.ok && (
        <span role="alert" className="small" style={{ color: "var(--red)" }}>
          {state.message}
        </span>
      )}
    </span>
  );
}

export function BulkDismissForm() {
  const { state, pending, onSubmit, formRef } = useFormAction(bulkDismissCatalogueAction);
  return (
    <form id="bulk-dismiss" ref={formRef} onSubmit={onSubmit} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status" style={{ flexBasis: "100%" }}>
          {state.message}
        </div>
      )}
      <label className="small" htmlFor="bulk-dismiss-reason">
        Ignore the ticked drafts — reason:
      </label>
      <input id="bulk-dismiss-reason" name="reason" type="text" required placeholder="e.g. One-off project material" />
      <button className="btn btn-secondary" type="submit" disabled={pending}>
        {pending ? "Ignoring…" : "Ignore ticked drafts"}
      </button>
    </form>
  );
}
