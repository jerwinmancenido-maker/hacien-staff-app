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
  offRequiresApprover = false,
}: {
  itemId: string;
  intentOn: boolean;
  surface: "panel" | "list";
  /** Set when switching OFF needs a confirmation, and which wording. */
  offConfirm?: WebsiteSwitchConfirm;
  /** A deactivated product's ON is disabled — reactivation is the only path back (§5.2). */
  disableOn?: boolean;
  /** The record is published and the viewer is not an Approver:
   * switching OFF would unpublish, an Approver action (§5.5) — the
   * service refuses it, and the switch shows that instead of offering
   * a click that can only fail. */
  offRequiresApprover?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);
  // The confirm kind the SERVER armed after a stale render (the record
  // became published after this page rendered): the next click confirms
  // against the current state, not the rendered one (T7).
  const [armedKind, setArmedKind] = useState<Exclude<WebsiteSwitchConfirm, null> | null>(null);
  const action = surface === "panel" ? setItemWebsiteIntentFromPanelAction : setItemWebsiteIntentFromListAction;
  const offGated = intentOn && offRequiresApprover;
  const disabled = pending || offGated || (!intentOn && disableOn);

  async function onClick() {
    const kind = armedKind ?? offConfirm;
    if (intentOn && kind && !window.confirm(CONFIRM_TEXT[kind])) return;
    setPending(true);
    try {
      // The confirmation is bound to the kind dialogued: the server
      // proceeds only if that kind still matches the record's current
      // state, and re-arms with the current kind when it has moved.
      const res = await action(itemId, !intentOn, intentOn ? kind : null);
      signalSessionExpired(res);
      setState(res);
      if (res.confirmKind) {
        setArmedKind(res.confirmKind as Exclude<WebsiteSwitchConfirm, null>);
      } else if (res.ok) {
        setArmedKind(null);
        router.refresh();
      }
    } catch {
      setState({ message: "Something went wrong — reload the page and try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
      <button
        type="button"
        className={intentOn ? "btn btn-danger" : "btn"}
        onClick={onClick}
        disabled={disabled}
        title={
          offGated
            ? "Only an Approver can switch off a published listing."
            : !intentOn && disableOn
              ? "Reactivate the product before switching its listing on."
              : undefined
        }
      >
        {pending ? "Working…" : intentOn ? "Switch off" : "Switch on"}
      </button>
      {offGated && <span className="small faint">Only an Approver can switch off a published listing.</span>}
      {state.message && (
        <span role={state.ok ? "status" : "alert"} className="small" style={state.ok ? undefined : { color: "var(--red)" }}>
          {state.message}
        </span>
      )}
    </span>
  );
}
