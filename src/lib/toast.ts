/**
 * Phase 1b B15: the toast bus. Any client component can call showToast();
 * the single <Toaster /> mounted in the app layout listens and renders.
 * Kept as a window event so server components never need context plumbing.
 */
export type ToastKind = "ok" | "error" | "info";

export type ToastRequest = {
  message: string;
  kind?: ToastKind;
  /** Milliseconds before auto-dismiss. Errors ignore this (sticky). */
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
};

export const TOAST_EVENT = "hacien-toast";

export function showToast(req: ToastRequest) {
  window.dispatchEvent(new CustomEvent<ToastRequest>(TOAST_EVENT, { detail: req }));
}
