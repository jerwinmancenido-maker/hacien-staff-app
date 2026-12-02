"use client";

import { useEffect, useState } from "react";

/**
 * Phase 3 P3-E (#64): the phone-alerts opt-in. It lives in the bell
 * panel — the notifications home — and follows the sound switch's
 * per-user preference pattern: default OFF, remembered server-side.
 * The memory IS the subscription row: turning on asks the browser for
 * permission, subscribes THIS device and saves the subscription for
 * the signed-in user; turning off revokes the row and unsubscribes
 * the device. Renders nothing where push is unsupported; a server
 * without a valid VAPID pair shows the row as not set up.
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
        if (sub) setState("on");
        else if (Notification.permission === "denied") setState("denied");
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
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => {});
        await sub.unsubscribe().catch(() => {});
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
