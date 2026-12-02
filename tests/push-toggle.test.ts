// Phase 3 fix round (F3): the phone-alerts toggle reconciles with the
// server row, not just the browser subscription.
//
// Before the fix the toggle read its on/off state solely from
// pushManager.getSubscription(): a server row revoked elsewhere left
// the toggle showing On while nothing could ever arrive, and on a
// shared device user B inherited user A's "On" — and B's turn-off
// unsubscribed the browser, silently killing A's delivery. The state
// derivation now lives in src/lib/push-toggle-state.ts and is pinned
// here; the wiring assertions pin that the component and the status
// route actually use it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { derivePushToggleState, shouldBrowserUnsubscribe } from "@/lib/push-toggle-state";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("F3 toggle state derivation", () => {
  it("is on only when the browser subscription AND this user's live server row agree", () => {
    expect(derivePushToggleState({ browserSubscription: true, serverRowLive: true, permission: "granted" })).toBe("on");
    expect(derivePushToggleState({ browserSubscription: true, serverRowLive: false, permission: "granted" })).toBe("off");
  });

  it("falls back to the browser fact when the status read failed (null)", () => {
    expect(derivePushToggleState({ browserSubscription: true, serverRowLive: null, permission: "granted" })).toBe("on");
  });

  it("without a browser subscription, denied permission reads denied and anything else off", () => {
    expect(derivePushToggleState({ browserSubscription: false, serverRowLive: false, permission: "denied" })).toBe("denied");
    expect(derivePushToggleState({ browserSubscription: false, serverRowLive: null, permission: "default" })).toBe("off");
    // A live row without a browser subscription cannot receive on
    // THIS device — off, and turning on re-saves the row.
    expect(derivePushToggleState({ browserSubscription: false, serverRowLive: true, permission: "granted" })).toBe("off");
  });

  it("turning off tears down the browser subscription only when it is this user's own live row", () => {
    expect(shouldBrowserUnsubscribe(true)).toBe(true);
    // Another user's subscription on a shared device: leave it alone.
    expect(shouldBrowserUnsubscribe(false)).toBe(false);
    // Status unknown: the server revoke alone stops this user's alerts.
    expect(shouldBrowserUnsubscribe(null)).toBe(false);
  });
});

describe("F3 status route + toggle wiring", () => {
  const route = read("src/app/api/push/status/route.ts");
  const toggle = read("src/components/PushAlertsToggle.tsx");

  it("the status route is session-gated and answers from the signed-in user's live row", () => {
    expect(route).toContain("getCurrentUser");
    expect(route).toContain("status: 401");
    expect(route).toContain("hasLivePushSubscription(user.id, endpoint)");
  });

  it("the toggle reconciles through the status route and scopes its browser unsubscribe", () => {
    expect(toggle).toContain("/api/push/status?endpoint=");
    expect(toggle).toContain("derivePushToggleState");
    expect(toggle).toContain("shouldBrowserUnsubscribe");
  });
});
