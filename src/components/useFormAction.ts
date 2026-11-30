"use client";

import { startTransition, useActionState, useEffect, type FormEvent } from "react";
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
export function useFormAction(action: (state: FormState, form: FormData) => Promise<FormState>) {
  const [state, dispatch, pending] = useActionState(action, {});
  useSessionExpiredSignal(state);
  const submit = (form: HTMLFormElement) => startTransition(() => dispatch(new FormData(form)));
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    submit(e.currentTarget);
  };
  return { state, pending, onSubmit, submit };
}
