"use client";

import { useEffect, useState } from "react";
import { derivePushToggleState, shouldBrowserUnsubscribe } from "@/lib/push-toggle-state";

/**
 * Phase 3 P3-E (#64): the phone-alerts opt-in. It lives in the bell
 * panel — the notifications home — and follows the sound switch's
 * per-user preference pattern: default OFF, remembered server-side.
 * The memory IS the subscription row: turning on asks the browser for
 * permission, subscribes THIS device and saves the subscription for
 * the signed-in user; turning off revokes the row and unsubscribes
 * the device. Renders nothing where push is unsupported; a server
 * without a valid VAPID pair shows the row as not set up.
 *
 * Fix round (F3): the on/off state is RECONCILED, not read from the
 * browser alone — the browser subscription is checked against the
 * server's live row for the signed-in user on this endpoint
 * (/api/push/status). A row revoked server-side reads off even while
 * the browser subscription still validates, and on a shared device
 * another user's subscription no longer reads as this user's On;
 * turning off then revokes only this user's row and leaves the
 * browser subscription (and the other user's alerts) alone.
 */
type ToggleState = "loading" | "unsupported" | "unconfigured" | "off" | "on" | "denied" | "busy";

function vapidKeyToBuffer(base64Url: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const view = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) view[i] = raw.charCodeAt(i);
  return buffer;
}

/**
 * The server half of the toggle's state: does the signed-in user hold
 * a live row for this endpoint? Null when the read itself failed —
 * the derivation then falls back to the browser fact.
 */
async function fetchServerRowLive(endpoint: string): Promise<boolean | null> {
  try {
    const res = await fetch(`/api/push/status?endpoint=${encodeURIComponent(endpoint)}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { subscribed?: unknown };
    return data.subscribed === true;
  } catch {
    return null;
  }
}

export function PushAlertsToggle() {
  const [state, setState] = useState<ToggleState>("loading");
  const [publicKey, setPublicKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        if (!cancelled) setState("unsupported");
        return;
      }
      try {
        const res = await fetch("/api/push/public-key", { headers: { accept: "application/json" } });
        const data = (await res.json()) as { publicKey?: unknown };
        if (cancelled) return;
        if (!res.ok || typeof data.publicKey !== "string" || data.publicKey.length === 0) {
          setState("unconfigured");
          return;
        }
        setPublicKey(data.publicKey);
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (cancelled) return;
        if (sub) {
          // Reconcile: the browser subscription counts as ON only
          // with a live server row for THIS user behind it (F3).
          const live = await fetchServerRowLive(sub.endpoint);
          if (cancelled) return;
          setState(
            derivePushToggleState({
              browserSubscription: true,
              serverRowLive: live,
              permission: Notification.permission,
            }),
          );
        } else if (Notification.permission === "denied") setState("denied");
        else setState("off");
      } catch {
        if (!cancelled) setState("unsupported");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function turnOn() {
    if (!publicKey) return;
    setState("busy");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKeyToBuffer(publicKey),
      });
      const json = sub.toJSON();
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
      });
      if (!res.ok) {
        // The server refused the row — leave no orphan subscription.
        await sub.unsubscribe().catch(() => {});
        setState("off");
        return;
      }
      setState("on");
    } catch {
      setState("off");
    }
  }

  async function turnOff() {
    setState("busy");
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        // Whose subscription is this browser holding? Only the
        // signed-in user's own live row may be torn down in the
        // browser (F3).
        const live = await fetchServerRowLive(sub.endpoint);
        // The revoke route keys by session user, so this can only
        // ever revoke the signed-in user's own row.
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => {});
        if (shouldBrowserUnsubscribe(live)) {
          await sub.unsubscribe().catch(() => {});
        }
        // Otherwise the browser subscription is another user's (or
        // its ownership is unknown): leave it subscribed — the
        // server revoke above is what stops THIS user's alerts.
      }
      setState("off");
    } catch {
      setState("on");
    }
  }

  if (state === "loading" || state === "unsupported") return null;

  return (
    <div className="notif-panel-head">
      <span className="small">Phone alerts</span>
      {state === "unconfigured" ? (
        <span className="small faint">Not set up yet</span>
      ) : state === "denied" ? (
        <span className="small faint">Blocked in browser settings</span>
      ) : (
        <button
          type="button"
          className="btn-link small"
          disabled={state === "busy"}
          onClick={() => void (state === "on" ? turnOff() : turnOn())}
        >
          {state === "busy" ? "Working…" : state === "on" ? "On — turn off" : "Off — turn on"}
        </button>
      )}
    </div>
  );
}
