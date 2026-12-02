/**
 * Phase 3 fix round (F3): the phone-alerts toggle's state rules.
 *
 * The toggle's on/off is a reconciliation of TWO facts, not one: the
 * browser holds a push subscription for this device AND the server
 * holds a LIVE subscription row for the signed-in user on that same
 * endpoint. The browser fact alone misleads twice over — a row
 * revoked server-side leaves the browser subscription validating
 * locally (the toggle says On while nothing can ever arrive), and on
 * a shared device the browser subscription may be another user's
 * entirely (their On, inherited; and turning it off in the browser
 * would silently kill their delivery).
 */

/** Derive the toggle's display state from the reconciled facts. */
export function derivePushToggleState(input: {
  browserSubscription: boolean;
  /** Null when the status read itself failed — fall back to the browser fact. */
  serverRowLive: boolean | null;
  permission: string;
}): "on" | "off" | "denied" {
  if (input.browserSubscription) {
    // A live row for THIS user is what makes the browser subscription
    // theirs; without one the device is not receiving for them.
    return input.serverRowLive === false ? "off" : "on";
  }
  return input.permission === "denied" ? "denied" : "off";
}

/**
 * Turning off may tear down the browser subscription only when that
 * subscription is the signed-in user's own live row. On a shared
 * device it can be another user's — unsubscribing it in the browser
 * would silently end their alerts while their server row stays live.
 * When the status read failed (null), leave the browser subscription
 * alone too: the server revoke is the part that stops this user's
 * own alerts.
 */
export function shouldBrowserUnsubscribe(serverRowLive: boolean | null): boolean {
  return serverRowLive === true;
}
