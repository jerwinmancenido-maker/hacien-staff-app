"use client";

import type { SaveStatus as SaveStatusKind } from "@/components/useFormAction";

/**
 * Phase 1b B21: the small status beside a Save button — "Saving...", then
 * "Saved ✓"; on failure "Not saved" with a Retry that re-submits the form.
 * It always agrees with the toast because both read the same result.
 */
export function SaveStatus({ status, onRetry }: { status: SaveStatusKind; onRetry?: () => void }) {
  if (status === "idle") return null;
  if (status === "saving") {
    return (
      <span className="save-status" role="status">
        Saving…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="save-status save-status-ok" role="status">
        Saved ✓
      </span>
    );
  }
  return (
    <span className="save-status save-status-err" role="alert">
      Not saved{" "}
      {onRetry ? (
        <button type="button" className="btn-link small" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </span>
  );
}
