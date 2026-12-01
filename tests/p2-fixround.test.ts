import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { responseIsCurrent } from "@/lib/notification-types";
import {
  SCROLL_RESTORE_MAX_ATTEMPTS,
  initialScrollRestoreStep,
  scrollRestoreContinues,
  type ScrollRestoreStep,
} from "@/lib/scroll-memory";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

describe("fix round F4 — the bell's response-ordering rule", () => {
  it("a response applies only while its request generation is still current", () => {
    expect(responseIsCurrent(3, 3)).toBe(true);
    expect(responseIsCurrent(0, 0)).toBe(true);
  });

  it("a response requested before a local action is stale and drops", () => {
    // Poll requested at generation 3; a mark-all flip advanced the
    // generation to 4 while it was in flight — its count must not land.
    expect(responseIsCurrent(3, 4)).toBe(false);
    // A feed refresh requested before two local actions is staler still.
    expect(responseIsCurrent(3, 5)).toBe(false);
  });

  it("the bell wires the rule into the poll and the feed refresh", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    expect(bell).toContain("const requestEpoch = epochRef.current;");
    expect(bell).toContain("responseIsCurrent(requestEpoch, epochRef.current)");
    // The mark-all flip and its success both advance the generation.
    const markAll = bell.slice(bell.indexOf("async function markAllRead()"));
    expect(markAll).toContain("epochRef.current += 1;");
  });
});

describe("fix round F3 — the bell resyncs from fresh server props", () => {
  it("adopts new props unless a mark-all flip is in flight", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    expect(bell).toContain("appliedPropsRef");
    expect(bell).toContain("if (serverSections === appliedPropsRef.current) return;");
    expect(bell).toContain("if (busyRef.current) return; // dropped on purpose — see busyRef above");
    expect(bell).toContain("setSections(serverSections);");
  });
});

describe("fix round S-A — mark-all busy guard", () => {
  it("ignores clicks while the save is in flight (mirrors ReminderDoneButton)", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    const markAll = bell.slice(bell.indexOf("async function markAllRead()"));
    const body = markAll.slice(0, markAll.indexOf("showToast"));
    // The guard is the first thing the handler does, and the flag is
    // taken before the flip and released after the save settles.
    expect(body.indexOf("if (busyRef.current) return;")).toBeGreaterThan(-1);
    expect(body.indexOf("if (busyRef.current) return;")).toBeLessThan(body.indexOf("busyRef.current = true;"));
    expect(body.indexOf("busyRef.current = true;")).toBeLessThan(body.indexOf("setSections(flipped)"));
    expect(body).toContain("busyRef.current = false;");
    const reminder = src("src/app/(app)/reminders/ReminderDoneButton.tsx");
    expect(reminder).toContain("if (busyRef.current) return;");
  });
});

describe("fix round F1/F2 — the feed carries full lists with per-item identities", () => {
  it("no bell section caps its items at five any more", () => {
    const lib = src("src/lib/notifications.ts");
    expect(lib).not.toContain("take: 5");
    expect(lib).not.toContain(".slice(0, 5)");
    const storeOrders = src("src/lib/store-orders/views.ts");
    const bellData = storeOrders.slice(storeOrders.indexOf("storeOrderBellData"));
    expect(bellData).not.toContain("take: 5");
    expect(bellData).toContain("key: o.id");
  });

  it("items key on their source records; the aggregate keys on its membership fingerprint", () => {
    const lib = src("src/lib/notifications.ts");
    expect(lib).toContain("key: q.id"); // approvals — the quote
    expect(lib).toContain("key: b.id"); // due-soon — the billing
    expect(lib).toContain("key: po.id"); // late — the purchase order
    expect(lib).toContain("key: r.id"); // goods received — the REPORT (not its PO)
    // Micro-round: the aggregate's fragment is a membership
    // fingerprint — count + newest overdue billing id — so a
    // same-count composition change resurfaces it too (F1 keyed it
    // on the count alone, which a swap at the same count defeated).
    expect(lib).toContain("key: `${aging.overdueCount}:${aging.newestOverdueBillingId ?? \"\"}`"); // overdue aggregate
  });

  it("the panel renders the display slice under per-item keys, with a count-based +N more", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    expect(bell).toContain("notificationDisplayedItems(section).map");
    expect(bell).toContain("key={notificationItemKey(section.key, item)}");
    // The "+N more" figure was items-based when F1 landed (the
    // carried list equalled the true total then); the micro-round's
    // 500-item cap broke that equality, so the line now derives from
    // the section's true count via notificationMoreCount (the
    // computation itself is pinned in p2-microround).
    expect(bell).toContain("notificationMoreCount(section)");
    // Item clicks match by read-state key, never by href alone.
    expect(bell).toContain("notificationItemKey(s.key, i) === clickedKey");
  });
});

describe("fix round S-B — settle-aware scroll restore stepping", () => {
  it("stops at once when the saved offset is reached", () => {
    const { keepGoing } = scrollRestoreContinues(initialScrollRestoreStep(), true, 2000);
    expect(keepGoing).toBe(false);
  });

  it("keeps going while the page height is still growing (skeleton → content)", () => {
    let step: ScrollRestoreStep = initialScrollRestoreStep();
    for (const height of [400, 900, 1600, 2400]) {
      const r = scrollRestoreContinues(step, false, height);
      expect(r.keepGoing).toBe(true);
      step = r.next;
    }
  });

  it("stops once the height has been identical for the stable-frame count", () => {
    let step: ScrollRestoreStep = initialScrollRestoreStep();
    let keepGoing = true;
    let attempts = 0;
    while (keepGoing && attempts < 20) {
      const r = scrollRestoreContinues(step, false, 1200);
      step = r.next;
      keepGoing = r.keepGoing;
      attempts += 1;
    }
    expect(keepGoing).toBe(false);
    // First sighting + the stable frames, then it gives up.
    expect(attempts).toBe(4);
  });

  it("never exceeds the attempt budget, even if the height grows forever", () => {
    let step: ScrollRestoreStep = initialScrollRestoreStep();
    let attempts = 0;
    let keepGoing = true;
    while (keepGoing) {
      const r = scrollRestoreContinues(step, false, 1000 + attempts * 10);
      step = r.next;
      keepGoing = r.keepGoing;
      attempts += 1;
    }
    expect(attempts).toBe(SCROLL_RESTORE_MAX_ATTEMPTS);
  });

  it("the component re-applies across frames and cancels its pending save frame on cleanup", () => {
    const restore = src("src/components/ListScrollRestore.tsx");
    expect(restore).toContain("scrollRestoreContinues");
    expect(restore).toContain("requestAnimationFrame(attemptRestore)");
    expect(restore).toContain("if (saveRaf) cancelAnimationFrame(saveRaf);");
  });
});

describe("fix round S-D — a throwing AudioContext can never reach callers", () => {
  it("the shared-context construction sits inside a try/catch that yields null", () => {
    const sound = src("src/lib/sound.ts");
    const fn = sound.slice(sound.indexOf("function sharedContext()"));
    const body = fn.slice(0, fn.indexOf("function scheduleTone"));
    expect(body).toContain("sharedCtx = new AC();");
    expect(body.indexOf("try {")).toBeLessThan(body.indexOf("sharedCtx = new AC();"));
    expect(body).toContain("catch");
    expect(body).toContain("return null;");
  });
});
