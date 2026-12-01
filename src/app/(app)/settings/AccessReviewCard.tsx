"use client";

import { useActionState, useEffect, useState } from "react";
import { markAccessReviewedAction } from "./actions";
import { useSessionExpiredSignal } from "@/components/useFormAction";
import { accessReviewDue, accessReviewLabel } from "@/lib/access-review";
import { formatDateTime } from "@/lib/format";

/** S-58: quarterly access review reminder. Admin checks the user list, then records the review. */
export function AccessReviewCard({ lastReviewedAt }: { lastReviewedAt: Date | null }) {
  const [state, action, pending] = useActionState(markAccessReviewedAction, {});
  useSessionExpiredSignal(state);
  // Phase 2 P2-I (#53): this label is the app's relative time — it
  // re-renders every minute so "Reviewed today" becomes "Reviewed 1
  // day ago" at the Manila day boundary without a reload, and the
  // exact time sits on hover (title) below.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  const due = accessReviewDue(lastReviewedAt);
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="label">Access review</div>
      <p>
        Last review:{" "}
        <span title={lastReviewedAt ? `Reviewed on ${formatDateTime(lastReviewedAt)}` : undefined}>
          {accessReviewLabel(lastReviewedAt)}
        </span>
        . {due ? "Review who can sign in and with which roles, then mark it reviewed." : "Next review is due after 90 days."}
      </p>
      <form action={action}>
        {state.message && (
          <p className="small" role="status">
            {state.message}
          </p>
        )}
        <button className="btn btn-secondary" type="submit" disabled={pending}>
          {pending ? "Recording…" : "Mark access reviewed today"}
        </button>
      </form>
    </div>
  );
}
