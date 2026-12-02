import { playSoftAlert } from "@/lib/sound";
import { buzzError } from "@/lib/vibrate";

/**
 * Phase 1b B15: the toast bus. Any client component can call showToast();
 * the single <Toaster /> mounted in the app layout listens and renders.
 * Kept as a window event so server components never need context plumbing.
 * Phase 2 P2-C #37: an error toast also plays the soft alert (sound C)
 * when the user's sound switch is on — always alongside the visible
 * error, never as the only signal.
 * Phase 3 P3-G #57: the same point also fires the error buzz, gated by
 * the same switch (see lib/vibrate) — again alongside, never instead.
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
  if (req.kind === "error") playSoftAlert();
  if (req.kind === "error") buzzError();
}
