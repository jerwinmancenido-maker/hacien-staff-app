"use client";

// The Show-on-website switch for the Item-side surfaces (detail plan
// §5.2): the Item form's Website panel and the Items-list quick toggle.
// Both call the item-scoped actions, which route to the ONE service
// state machine — the panel surface may completion-publish (T1–T5),
// the list surface flips intent only (T6). OFF on a live record asks
// first (T7); OFF on a published-but-not-served record uses the
// already-off wording (T7/T8's not-served path). The confirm kind is
// derived server-side and passed in — this component only asks.

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FormState } from "@/lib/validation/forms";
import { signalSessionExpired } from "@/components/useFormAction";
import { setItemWebsiteIntentFromListAction, setItemWebsiteIntentFromPanelAction } from "@/app/(app)/items/actions";
import type { WebsiteOffConfirm } from "@/lib/store-catalogue/panel-state";

export type WebsiteSwitchConfirm = WebsiteOffConfirm;

const CONFIRM_TEXT: Record<Exclude<WebsiteSwitchConfirm, null>, string> = {
  live: "This product is live — its page will 404 at the next sync. Switch off?",
  not_served_deactivated:
    "This product is already off the website — switching off also stops it coming back if the product is reactivated. Continue?",
  not_served_hidden:
    "This product is already off the website (it is hidden) — switching off unpublishes it, so it won't come back on its own. Continue?",
};

export function ItemWebsiteSwitch({
  itemId,
  intentOn,
  surface,
  offConfirm = null,
  disableOn = false,
}: {
  itemId: string;
  intentOn: boolean;
  surface: "panel" | "list";
  /** Set when switching OFF needs a confirmation, and which wording. */
  offConfirm?: WebsiteSwitchConfirm;
  /** A deactivated product's ON is disabled — reactivation is the only path back (§5.2). */
  disableOn?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);
  const action = surface === "panel" ? setItemWebsiteIntentFromPanelAction : setItemWebsiteIntentFromListAction;
  const disabled = pending || (!intentOn && disableOn);

  async function onClick() {
    if (intentOn && offConfirm && !window.confirm(CONFIRM_TEXT[offConfirm])) return;
    setPending(true);
    const res = await action(itemId, !intentOn);
    signalSessionExpired(res);
    setPending(false);
    setState(res);
    if (res.ok) router.refresh();
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
      <button
        type="button"
        className={intentOn ? "btn btn-danger" : "btn"}
        onClick={onClick}
        disabled={disabled}
        title={!intentOn && disableOn ? "Reactivate the product before switching its listing on." : undefined}
      >
        {pending ? "Working…" : intentOn ? "Switch off" : "Switch on"}
      </button>
      {state.message && (
        <span role={state.ok ? "status" : "alert"} className="small" style={state.ok ? undefined : { color: "var(--red)" }}>
          {state.message}
        </span>
      )}
    </span>
  );
}
