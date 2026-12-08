"use client";

// Publish / unpublish / hide / unhide + the intent switch for one
// catalogue record (catalogue plan §4.3, detail plan §5.2). Every button
// calls a server action that re-checks the permission server-side; the
// props only decide what renders. Refusals come back as plain-words
// messages — a publish refusal names the blocking issues still missing
// (pre-PR-3 that is the photo), it is not an error state.

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FormState } from "@/lib/validation/forms";
import { signalSessionExpired } from "@/components/useFormAction";
import {
  hideCatalogueAction,
  publishCatalogueAction,
  setCatalogueIntentAction,
  unhideCatalogueAction,
  unpublishCatalogueAction,
} from "@/app/(app)/store-catalogue/actions";

type ActionFn = (id: string) => Promise<FormState>;

function ActionButton({
  id,
  action,
  label,
  className = "btn btn-secondary",
  confirmText,
  disabled = false,
  note,
}: {
  id: string;
  action: ActionFn;
  label: string;
  className?: string;
  confirmText?: string;
  /** Renders the button disabled with an explanatory note — for an
   * action the service would only refuse for this viewer. */
  disabled?: boolean;
  note?: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);

  async function onClick() {
    if (confirmText && !window.confirm(confirmText)) return;
    setPending(true);
    const res = await action(id);
    signalSessionExpired(res);
    setPending(false);
    setState(res);
    if (res.ok) router.refresh();
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button type="button" className={className} onClick={onClick} disabled={pending || disabled}>
        {pending ? "Working…" : label}
      </button>
      {disabled && note && <span className="small faint">{note}</span>}
      {state.message && (
        <span role={state.ok ? "status" : "alert"} className="small" style={state.ok ? undefined : { color: "var(--red)" }}>
          {state.message}
        </span>
      )}
    </span>
  );
}

export function CatalogueRecordActions({
  id,
  published,
  hidden,
  intentOn,
  canEdit,
  canApprove,
  showIntentSwitch = true,
}: {
  id: string;
  published: boolean;
  hidden: boolean;
  intentOn: boolean;
  canEdit: boolean;
  canApprove: boolean;
  /** Shelf-2 records (itemId = null) render NO intent switch in v1
   * (detail plan §5.2) — Publish/Unpublish alone controls them. */
  showIntentSwitch?: boolean;
}) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-start" }}>
      {canEdit && showIntentSwitch && (
        <ActionButton
          id={id}
          action={(rid) => setCatalogueIntentAction(rid, !intentOn)}
          label={intentOn ? "Switch off (stop showing)" : "Switch on (show on website)"}
          className={intentOn ? "btn btn-danger" : "btn"}
          confirmText={
            intentOn && published
              ? "This listing is live — switching off unpublishes it and its page will 404 at the next sync. Continue?"
              : undefined
          }
          disabled={intentOn && published && !canApprove}
          note={
            intentOn && published && !canApprove
              ? "Only an Approver can switch off a published listing."
              : undefined
          }
        />
      )}
      {canApprove &&
        (published ? (
          <ActionButton
            id={id}
            action={unpublishCatalogueAction}
            label="Unpublish"
            className="btn btn-danger"
            confirmText="Unpublish this listing? Its page will 404 at the next sync."
          />
        ) : (
          <ActionButton id={id} action={publishCatalogueAction} label="Publish" className="btn" />
        ))}
      {canEdit &&
        (hidden ? (
          <ActionButton
            id={id}
            action={unhideCatalogueAction}
            label="Unhide"
            disabled={published && !canApprove}
            note={published && !canApprove ? "Only an Approver can unhide a published listing." : undefined}
          />
        ) : (
          <ActionButton
            id={id}
            action={hideCatalogueAction}
            label="Hide"
            disabled={published && !canApprove}
            note={published && !canApprove ? "Only an Approver can hide a published listing." : undefined}
          />
        ))}
    </div>
  );
}
