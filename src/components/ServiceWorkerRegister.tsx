"use client";

import { useEffect } from "react";

/**
 * Phase 3 #63 (P3-D): registers the push-carrier service worker
 * (public/sw.js) so P3-E can deliver Web Push. The worker stores
 * nothing and never intercepts a fetch — registration is the whole
 * job here. Failure-silent by design: an unsupported browser, a
 * blocked registration, or a non-secure context simply skips it and
 * the app works exactly as before.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // No worker, no push — the app itself is unaffected.
    });
  }, []);
  return null;
}
