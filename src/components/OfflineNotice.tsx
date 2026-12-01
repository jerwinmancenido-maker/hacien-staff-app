"use client";

import { useEffect, useReducer } from "react";
import { offlineNoticeReducer, type OfflineNoticeState } from "@/lib/offline-notice";

/**
 * Phase 2 P2-I (#51): the app-level offline notice. While the browser is
 * offline a persistent banner sits at the top (the session-expired
 * banner's fixed idiom) — it does not fade away while the user is still
 * offline. When the connection returns it clears, leaving a brief
 * "Back online" note. Browser online/offline events only; no polling.
 */
export function OfflineNotice() {
  const [state, dispatch] = useReducer(offlineNoticeReducer, "online" as OfflineNoticeState);

  useEffect(() => {
    if (!navigator.onLine) dispatch("went-offline");
    const off = () => dispatch("went-offline");
    const on = () => dispatch("came-online");
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => {
      window.removeEventListener("offline", off);
      window.removeEventListener("online", on);
    };
  }, []);

  // The back-online note is brief; the offline notice never times out.
  useEffect(() => {
    if (state !== "back") return;
    const id = setTimeout(() => dispatch("expire"), 3000);
    return () => clearTimeout(id);
  }, [state]);

  if (state === "online") return null;
  if (state === "back") {
    return (
      <div className="offline-banner offline-banner-back" role="status" data-offline-notice="back">
        <span>Back online.</span>
      </div>
    );
  }
  return (
    <div className="offline-banner" role="alert" data-offline-notice="offline">
      <span>You are offline. What you save now may not go through until you are back online.</span>
    </div>
  );
}
