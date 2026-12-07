"use client";

// The list page's "New plan" mini-form (PR 4): creates a Shelf-2
// subscription plan draft and lands on its edit page. A client
// component only for the pending state — while the create is in
// flight the button and field disable, so a double-click or an
// impatient retry cannot mint two identical drafts (plan names are
// not unique and records cannot be deleted, only ignored).

import { useFormStatus } from "react-dom";

function Fields() {
  const { pending } = useFormStatus();
  return (
    <>
      <input name="planName" placeholder="New subscription plan name" aria-label="New subscription plan name" maxLength={191} disabled={pending} />
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Creating…" : "New plan"}
      </button>
    </>
  );
}

export function NewPlanForm({ action }: { action: (form: FormData) => Promise<void> }) {
  return (
    <form action={action} style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
      <Fields />
    </form>
  );
}
