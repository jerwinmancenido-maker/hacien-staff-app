import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  notificationUnreadTotal,
  sectionsWithAllItemsRead,
  shouldRollbackMarkAll,
  type NotificationSection,
} from "@/lib/notification-types";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

const SECTIONS: NotificationSection[] = [
  {
    key: "approvals",
    label: "Approvals",
    count: 2,
    href: "/approvals",
    items: [
      { label: "Quote QT-1 waiting", href: "/quotes/1" },
      { label: "Quote QT-2 waiting", href: "/quotes/2", read: true },
    ],
  },
  {
    key: "overdue",
    label: "Overdue",
    count: 1,
    href: "/billing",
    items: [{ label: "Billing BL-1 overdue", href: "/billing/billings/1" }],
  },
];

describe("P2-D instant-show saves (#33) — bell mark-all-read flip", () => {
  it("the flip marks every listed item read and the unread total drops to 0", () => {
    const flipped = sectionsWithAllItemsRead(SECTIONS);
    expect(flipped.every((s) => s.items.every((i) => i.read === true))).toBe(true);
    expect(notificationUnreadTotal(flipped)).toBe(0);
    // Labels, hrefs and counts are untouched by the flip.
    expect(flipped.map((s) => s.key)).toEqual(["approvals", "overdue"]);
    expect(flipped[0]!.items.map((i) => i.href)).toEqual(["/quotes/1", "/quotes/2"]);
    expect(flipped[0]!.count).toBe(2);
  });

  it("the flip never mutates the pre-click state — it stays intact as the rollback target", () => {
    const flipped = sectionsWithAllItemsRead(SECTIONS);
    expect(flipped).not.toBe(SECTIONS);
    expect(SECTIONS[0]!.items[0]!.read).toBeUndefined();
    expect(notificationUnreadTotal(SECTIONS)).toBe(2);
  });

  it("rollback is allowed only while the flipped state is still the one on screen", () => {
    const flipped = sectionsWithAllItemsRead(SECTIONS);
    // Nothing newer landed: the failure restores the pre-click state.
    expect(shouldRollbackMarkAll(flipped, flipped)).toBe(true);
    // A newer state (feed refresh, item click) replaced it — even one
    // with identical content: the stale failure must not roll back
    // over it. The last user action wins.
    const newer = sectionsWithAllItemsRead(SECTIONS);
    expect(shouldRollbackMarkAll(newer, flipped)).toBe(false);
    expect(shouldRollbackMarkAll(SECTIONS, flipped)).toBe(false);
  });

  it("mark-all flips BEFORE the save fires, and failure restores + toasts", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    const fn = bell.slice(bell.indexOf("async function markAllRead()"));
    const body = fn.slice(0, fn.indexOf("\n  }", fn.indexOf("showToast")));
    // Instant-show order: state flip and badge zeroing precede the POST.
    expect(body.indexOf("setSections(flipped)")).toBeGreaterThan(-1);
    expect(body.indexOf("setSections(flipped)")).toBeLessThan(body.indexOf('fetch("/api/notifications/mark-all-read"'));
    expect(body.indexOf("applyLocalUnread(0)")).toBeLessThan(body.indexOf('fetch("/api/notifications/mark-all-read"'));
    // Failure path: guarded rollback to the pre-click sections + count,
    // and an error toast (kind "error" also plays the soft alert, P2-C).
    expect(body).toContain("shouldRollbackMarkAll(sectionsRef.current, flipped)");
    expect(body).toContain("setSections(previous)");
    expect(body).toContain("applyLocalUnread(notificationUnreadTotal(previous))");
    expect(body).toContain('kind: "error"');
    expect(body).toContain("Could not mark all read.");
    // The old wait-for-the-server shape is gone: no early silent return.
    expect(body).not.toContain("if (!res.ok) return;");
  });

  it("single-item mark-read was already instant-show (flip first, keepalive save behind)", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    const fn = bell.slice(bell.indexOf("function onItemClick"));
    const body = fn.slice(0, fn.indexOf("\n  }", fn.indexOf("setOpen(false)")));
    expect(body).toContain('fetch("/api/notifications/mark-read"');
    expect(body).toContain("keepalive: true");
    expect(body.indexOf("setSections(next)")).toBeGreaterThan(-1);
  });
});

describe("P2-D census locks — the surfaces that needed no build", () => {
  it("reminder Done/Undo: instant fade at click, save behind it, failure toasts and un-fades", () => {
    const btn = src("src/app/(app)/reminders/ReminderDoneButton.tsx");
    // The fade (the visible flip) is set at click time, before the save runs.
    expect(btn).toContain("setFading(true)");
    // A failed save reports and the finally block clears the fade — rollback.
    expect(btn).toContain("Could not save. The reminder is unchanged — try again.");
    expect(btn).toContain('kind: "error"');
    // Rapid clicks cannot race a second save: the busy lock is taken first.
    expect(btn).toContain("if (busyRef.current) return;");
  });

  it("preference toggles are local by nature: sound + reduce-motion flip instantly, no server save", () => {
    const sound = src("src/components/SoundSwitch.tsx");
    expect(sound).toContain("writeSoundEnabled(window.localStorage, userId, !on)");
    expect(sound).not.toContain("fetch(");
    const menu = src("src/components/AccountMenu.tsx");
    expect(menu).toContain('document.documentElement.dataset.motion = "reduce"');
    expect(menu).not.toContain("/api/");
  });

  it("tab switches carry no blocking save: record tabs are links, view mode is local state + storage", () => {
    const list = src("src/components/RecordList.tsx");
    const fn = list.slice(list.indexOf("function changeView"));
    const body = fn.slice(0, fn.indexOf("\n  }"));
    // Local state flips first; the storage write happens behind it.
    // (P2-G #46 consolidated the write onto the shared guarded-storage
    // helper — guardedSet is the localStorage write now.)
    expect(body.indexOf("setLocalMode(mode)")).toBeLessThan(body.indexOf("guardedSet"));
    expect(body).not.toContain("fetch(");
  });

  it("document saves are untouched: no document editor or save action references the instant-show helpers", () => {
    for (const p of [
      "src/components/docs/QuoteEditor.tsx",
      "src/components/RecordList.tsx",
      "src/components/RemindMeForm.tsx",
    ]) {
      expect(src(p)).not.toContain("sectionsWithAllItemsRead");
      expect(src(p)).not.toContain("shouldRollbackMarkAll");
    }
    // The reminder save action itself is unchanged server-side waiting
    // behaviour: the client fires it and the button handles the result.
    const actions = src("src/app/(app)/reminders/actions.ts");
    expect(actions).toContain("await setReminderDone(id, user.id, done)");
  });
});
