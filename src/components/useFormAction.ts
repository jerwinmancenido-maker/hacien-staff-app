"use client";

import { startTransition, useActionState, useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { showToast } from "@/lib/toast";
import { playSavePop } from "@/lib/sound";
import { buzzSave } from "@/lib/vibrate";
import type { FormState } from "@/lib/validation/forms";
import { dirtyForms, snapshotEntries, snapshotsEqual, type FormSnapshot } from "@/lib/dirty-forms";

/**
 * #52 tracking snapshots skip fields the editor marks
 * `data-dirty-exempt`: submit-time instruction flags that code sets
 * imperatively just before submit and that React restores afterwards
 * (QuoteEditor's alsoMarkSent / alsoMarkSentConfirmed /
 * confirmDuplicateName). They are not user content; counting them
 * would strand a phantom dirty — the baseline holding the submitted
 * "1" while the live field reads "" — that no edit can clear.
 */
function exemptFieldNames(form: HTMLFormElement): Set<string> {
  const names = new Set<string>();
  form.querySelectorAll("[data-dirty-exempt][name]").forEach((el) => {
    const name = el.getAttribute("name");
    if (name) names.add(name);
  });
  return names;
}

/** A form's current entries as the tracker sees them (exempt fields out). */
function trackedFormSnapshot(form: HTMLFormElement): FormSnapshot {
  const exempt = exemptFieldNames(form);
  return snapshotEntries([...new FormData(form).entries()].filter(([name]) => !exempt.has(name)));
}

/** A submitted FormData as the tracker sees it (exempt fields out). */
function trackedDataSnapshot(form: HTMLFormElement, data: FormData): FormSnapshot {
  const exempt = exemptFieldNames(form);
  return snapshotEntries([...data.entries()].filter(([name]) => !exempt.has(name)));
}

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

  // #52 (sign-out heads-up): unsaved-changes tracking for editors that
  // attach the returned formRef. The baseline is the form's entries at
  // attach; edits re-compare, deferred to a frame so controlled
  // editors have rendered their new values first. Typing fires
  // input/change; click-only edits (Add/Remove line, lot operations,
  // a SearchPicker pick) change React state with no such event, so a
  // click listener and a MutationObserver on the form feed the same
  // deferred compare. A save that comes back ok re-baselines to
  // exactly what was submitted and then re-compares the live form
  // against it; a failed save leaves the baseline alone, so the form
  // still reads dirty — the work really is unsaved. Forms that never
  // attach formRef are untouched by all of this.
  const formId = useId();
  const trackedForm = useRef<HTMLFormElement | null>(null);
  const baseline = useRef<FormSnapshot | null>(null);
  const submittedSnapshot = useRef<FormSnapshot | null>(null);
  const checkFrame = useRef(0);
  const rebaselineFrame = useRef(0);
  const formObserver = useRef<MutationObserver | null>(null);

  const checkDirty = useCallback(() => {
    const form = trackedForm.current;
    if (!form || !baseline.current) return;
    dirtyForms.setDirty(formId, !snapshotsEqual(baseline.current, trackedFormSnapshot(form)));
  }, [formId]);

  const scheduleCheck = useCallback(() => {
    cancelAnimationFrame(checkFrame.current);
    checkFrame.current = requestAnimationFrame(checkDirty);
  }, [checkDirty]);

  // A form 'reset' returns every field to its rendered defaults, so
  // the current entries become the clean state by definition.
  // QuoteEditor resets a NEW quote on mount (S-82, browser-Back
  // restore) in a layout effect that runs AFTER this ref captured the
  // baseline — a pre-reset baseline could then never match, and an
  // untouched form would read dirty forever. Re-baseline on reset,
  // deferred a frame: the reset event fires before the values are
  // actually restored.
  const rebaselineNow = useCallback(() => {
    const form = trackedForm.current;
    if (!form) return;
    baseline.current = trackedFormSnapshot(form);
    dirtyForms.setDirty(formId, false);
  }, [formId]);

  const scheduleRebaseline = useCallback(() => {
    cancelAnimationFrame(rebaselineFrame.current);
    rebaselineFrame.current = requestAnimationFrame(rebaselineNow);
  }, [rebaselineNow]);

  const formRef = useCallback(
    (form: HTMLFormElement | null) => {
      if (trackedForm.current) {
        const prev = trackedForm.current;
        prev.removeEventListener("input", scheduleCheck);
        prev.removeEventListener("change", scheduleCheck);
        prev.removeEventListener("click", scheduleCheck);
        prev.removeEventListener("reset", scheduleRebaseline);
        formObserver.current?.disconnect();
        formObserver.current = null;
        cancelAnimationFrame(checkFrame.current);
        cancelAnimationFrame(rebaselineFrame.current);
        dirtyForms.unregister(formId);
        trackedForm.current = null;
        baseline.current = null;
      }
      if (form) {
        trackedForm.current = form;
        baseline.current = trackedFormSnapshot(form);
        dirtyForms.register(formId);
        form.addEventListener("input", scheduleCheck);
        form.addEventListener("change", scheduleCheck);
        form.addEventListener("click", scheduleCheck);
        form.addEventListener("reset", scheduleRebaseline);
        // Structural edits with no click the form sees (a SearchPicker
        // pick confirmed with Enter closes its panel; a row add/remove
        // re-renders the lines) mutate the form's DOM. The compare is
        // read-only, so observing can never retrigger itself — worst
        // case is a redundant deferred compare.
        const observer = new MutationObserver(scheduleCheck);
        observer.observe(form, { childList: true, subtree: true, characterData: true });
        formObserver.current = observer;
      }
    },
    [formId, scheduleCheck, scheduleRebaseline],
  );

  const rebaselined = useRef<FormState | null>(null);
  useEffect(() => {
    if (!submitted || rebaselined.current === state) return;
    rebaselined.current = state;
    if (state.ok && trackedForm.current && submittedSnapshot.current) {
      baseline.current = submittedSnapshot.current;
      // Compare the CURRENT form against the new baseline instead of
      // forcing clean: anything typed while the save was in flight is
      // not in the submitted snapshot and must stay dirty.
      checkDirty();
    }
  }, [state, submitted, formId, checkDirty]);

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
      // Phase 3 P3-G #57: the save buzz rides the same point, gated by
      // the same switch (see lib/vibrate) — alongside the toast and the
      // pop, never the only signal.
      buzzSave();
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
    const data = new FormData(form);
    // #52: remember exactly what was sent — if the save comes back ok
    // it becomes the clean baseline (see the effect above). The
    // tracker's copy leaves the exempt submit-time flags out, like
    // every other tracking snapshot.
    submittedSnapshot.current = trackedDataSnapshot(form, data);
    startTransition(() => dispatch(data));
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
  return { state, pending, onSubmit, submit, saveStatus, retry, formRef };
}
