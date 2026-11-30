"use client";

import { useEffect, useRef, useState } from "react";
import { TOAST_EVENT, type ToastRequest } from "@/lib/toast";

type LiveToast = ToastRequest & { id: number };

/**
 * Phase 1b B15/B16: our own toasts (no package). Normal toasts leave after
 * 4-6s; errors stay until closed; at most 3 stack (a burst collapses into
 * the newest). Normal toasts render inside a polite aria-live region and
 * errors inside an assertive one, so screen readers announce both.
 * Z-order sits above drawers and dialogs per the plan.
 */
export function Toaster() {
  const [toasts, setToasts] = useState<LiveToast[]>([]);
  const nextId = useRef(1);

  useEffect(() => {
    function onToast(e: Event) {
      const req = (e as CustomEvent<ToastRequest>).detail;
      const id = nextId.current++;
      setToasts((cur) => {
        const next = [...cur, { ...req, id }];
        // Cap at 3, but errors stay until closed by contract, and a
        // toast carrying an action (Undo) must live out its window:
        // evict the oldest toast that is neither first; a protected
        // toast is evicted only when all three slots hold protected ones.
        while (next.length > 3) {
          const idx = next.findIndex((t) => t.kind !== "error" && !t.actionLabel);
          next.splice(idx === -1 ? 0 : idx, 1);
        }
        return next;
      });
      if (req.kind !== "error") {
        const ms = req.durationMs ?? 5000;
        window.setTimeout(() => {
          setToasts((cur) => cur.filter((t) => t.id !== id));
        }, ms);
      }
    }
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, []);

  function dismiss(id: number) {
    setToasts((cur) => cur.filter((t) => t.id !== id));
  }

  const normal = toasts.filter((t) => t.kind !== "error");
  const errors = toasts.filter((t) => t.kind === "error");

  const render = (t: LiveToast) => (
    <div key={t.id} className={`toast toast-${t.kind ?? "ok"}`} role="presentation">
      <span className="toast-msg">{t.message}</span>
      {t.actionLabel ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            t.onAction?.();
            dismiss(t.id);
          }}
        >
          {t.actionLabel}
        </button>
      ) : null}
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
        ×
      </button>
    </div>
  );

  return (
    <div className="toaster">
      <div aria-live="polite" className="toaster-region">
        {normal.map(render)}
      </div>
      <div aria-live="assertive" className="toaster-region">
        {errors.map(render)}
      </div>
    </div>
  );
}
