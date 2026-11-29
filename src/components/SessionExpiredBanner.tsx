"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/validation/forms";
import { SESSION_EXPIRED_EVENT, SESSION_RESTORED_EVENT } from "./useFormAction";

/**
 * Finding 1355: the one app-level banner for the session-expired save
 * refusal. A refused save used to redirect to a bare sign-in page — no
 * explanation, and the typed entries were thrown away with the page. Now
 * the save returns a flag instead (see runAction), the form keeps what was
 * typed, and this banner says what happened and offers the sign-in path.
 * Sign-in opens in a new tab so this page — and the entries on it — stay
 * put; back here, saving again just works.
 */
export function SessionExpiredBanner() {
  // The path the banner was raised on; it renders only while that page is
  // still showing. A successful save often ends in a redirect to the saved
  // record rather than an ok state — once the page has changed, this page's
  // refusal is over.
  const [shownOn, setShownOn] = useState<string | null>(null);
  const pathname = usePathname();
  useEffect(() => {
    const show = () => setShownOn(window.location.pathname);
    const hide = () => setShownOn(null);
    window.addEventListener(SESSION_EXPIRED_EVENT, show);
    window.addEventListener(SESSION_RESTORED_EVENT, hide);
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, show);
      window.removeEventListener(SESSION_RESTORED_EVENT, hide);
    };
  }, []);
  if (shownOn === null || pathname !== shownOn) return null;
  return (
    <div className="session-expired-banner" role="alert" data-session-expired>
      <span>
        {SESSION_EXPIRED_MESSAGE} What you typed is still on this page — sign in again, then save once more.
      </span>
      <a className="btn btn-sm" href="/login" target="_blank" rel="noreferrer">
        Sign in again
      </a>
      <button type="button" className="btn btn-sm btn-secondary" onClick={() => setShownOn(null)}>
        Dismiss
      </button>
    </div>
  );
}
