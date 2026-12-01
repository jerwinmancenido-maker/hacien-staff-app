"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { showToast } from "@/lib/toast";
import { playSavePop } from "@/lib/sound";
import type { FormState } from "@/lib/validation/forms";

/** Fired when a form save comes back session-expired; SessionExpiredBanner listens. */
export const SESSION_EXPIRED_EVENT = "hacien:session-expired";
/** Fired when a form save succeeds again, so the banner can clear itself. */
export const SESSION_RESTORED_EVENT = "hacien:session-restored";

/**
 * The shared signal for the session-expired save refusal (finding 1355).
 * When an action state carries the flag, tell the app-level banner; when a
 * save succeeds again, clear it. Every form on the useFormAction path gets
 * the banner with no per-form code; the other shared FormState consumers
 * (ConfirmAction) call this hook directly.
 */
export function useSessionExpiredSignal(state: FormState) {
  useEffect(() => {
    signalSessionExpired(state);
  }, [state]);
}

/**
 * The imperative half of the signal, for the shared FormState consumers
 * that run actions through useTransition and hold the returned state only
 * in a local variable (the document action menus, the approval inbox
 * rows, the void dialog). They hand the state here so an expired session
 * raises the same banner instead of leaving only their small inline
 * message with no way back to sign in.
 */
export function signalSessionExpired(state: FormState) {
  if (state.sessionExpired) window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  else if (state.ok) window.dispatchEvent(new Event(SESSION_RESTORED_EVENT));
}

/**
 * useActionState, submitted from onSubmit instead of <form action>.
 * React resets a form after an `action` submit, which wipes what the user typed
 * when the server returns a validation error; this keeps the inputs as they are.
 */
export type SaveStatus = "idle" | "saving" | "saved" | "failed";

export function useFormAction(
  action: (state: FormState, form: FormData) => Promise<FormState>,
  opts?: { savedMessage?: string },
) {
  const [state, dispatch, pending] = useActionState(action, {});
  useSessionExpiredSignal(state);
  const [submitted, setSubmitted] = useState(false);
  const lastForm = useRef<HTMLFormElement | null>(null);
  const toasted = useRef<FormState | null>(null);

  // Phase 1b B15: when a form that opted in (savedMessage) finishes a save,
  // toast the outcome once per result. Errors stay up until closed.
  useEffect(() => {
    if (!opts?.savedMessage || toasted.current === state) return;
    toasted.current = state;
    if (state.ok) {
      showToast({ message: opts.savedMessage, kind: "ok" });
      // Phase 2 P2-C #36: the save pop (sound B) rides the same
      // established save-feedback point, when the user's switch is on.
      playSavePop();
    } else if (state.fieldErrors && Object.keys(state.fieldErrors).length > 0) {
      showToast({ message: "Not saved. Fix the marked fields and try again.", kind: "error" });
    } else if (state.message) {
      // A server-only failure: show its plain message plus a next step.
      const msg = state.message.trim();
      showToast({ message: /try again/i.test(msg) ? msg : `${msg} Try again.`, kind: "error" });
    }
  }, [state, opts?.savedMessage]);

  const submit = (form: HTMLFormElement) => {
    lastForm.current = form;
    setSubmitted(true);
    startTransition(() => dispatch(new FormData(form)));
  };
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    submit(e.currentTarget);
  };
  const retry = () => {
    // Re-submit through the form's own onSubmit so the editors' gates
    // (missing-cost and withholding confirms) run exactly as on a Save
    // click — dispatching FormData from here would skip them.
    lastForm.current?.requestSubmit();
  };
  // B21: the inline save status is derived, never stored — pending wins,
  // then the latest result once something was submitted.
  const saveStatus: SaveStatus = pending
    ? "saving"
    : !submitted
      ? "idle"
      : state.ok
        ? "saved"
        : state.message || state.fieldErrors
          ? "failed"
          : "idle";
  return { state, pending, onSubmit, submit, saveStatus, retry };
}
