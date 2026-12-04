"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BellIcon } from "./Icons";
import { PushAlertsToggle } from "./PushAlertsToggle";
import { useFocusReturn } from "./useFocusReturn";
import { syncAppBadge } from "@/lib/app-badge";
import { showToast } from "@/lib/toast";
import {
  notificationDisplayedItems,
  notificationItemKey,
  notificationMoreCount,
  notificationUnreadTotal,
  responseIsCurrent,
  sectionsWithAllItemsRead,
  shouldPopUnreadBadge,
  shouldRollbackMarkAll,
  type NotificationItem,
  type NotificationSection,
} from "@/lib/notification-types";

const POLL_MS = 60_000;
const IDLE_AFTER_MS = 30 * 60_000;
const IDLE_POLL_MS = 5 * 60_000;

/**
 * S-57: the topbar bell — counts and links, no new page.
 * Phase 2 P2-A: the badge counts UNREAD items. Read state is per user
 * (NotificationRead rows, keyed by section + the item's identity
 * fragment). A light count-only poll keeps the badge fresh — every 60s
 * while the tab is visible, no fetches while hidden, backing off to
 * 5 min after 30 min without interaction. The full feed loads only when
 * the panel opens; the server-rendered sections are the initial paint.
 * Phase 2 P2-B: a poll-driven INCREASE plays one pop beat on the badge
 * (the number bump of #50 is the same beat). Decreases, first paint,
 * panel open/close and this tab's own mark-read actions stay silent,
 * and reduced motion suppresses the beat. See shouldPopUnreadBadge.
 * Phase 2 P2-D (#33): "Mark all read" is instant-show — the panel flips
 * to all-read first and the save runs behind it; on failure the
 * pre-click state returns with an error toast, unless a newer state
 * has already replaced the flipped one (the last user action wins).
 * Fix round (F1–F4, S-A): sections carry their FULL item lists — the
 * badge, the read state and the mark-all save cover every item, while
 * the panel renders at most NOTIFICATION_DISPLAY_LIMIT per section.
 * Fresh server props resync the bell (F3) unless a mark-all flip is in
 * flight; poll and feed responses apply only while the state
 * generation they were requested at is still current (F4, see
 * responseIsCurrent in notification-types); mark-all ignores clicks
 * while its save is in flight (S-A).
 */
export function NotificationsBell({ sections: serverSections }: { sections: NotificationSection[] }) {
  const [sections, setSections] = useState(serverSections);
  const [unread, setUnread] = useState(() => notificationUnreadTotal(serverSections));
  const [open, setOpen] = useState(false);
  // Finding 1648: closing the panel (Escape, outside click, item click)
  // returns focus to the bell button that opened it.
  useFocusReturn(open);
  const [popSeq, setPopSeq] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const lastActivityRef = useRef(0);
  // P2-B: the last unread value the user has been shown — the baseline a
  // polled value is compared against. Every path that changes the badge
  // (poll, feed refresh, this tab's mark-read actions) moves the baseline,
  // so only a genuine poll-driven rise above what was last shown can pop.
  const baselineRef = useRef(notificationUnreadTotal(serverSections));
  // P2-D: mirror of the sections on screen, so a failed mark-all save
  // can tell at failure time whether its own flipped state is still
  // the current one (see shouldRollbackMarkAll).
  const sectionsRef = useRef(serverSections);
  useEffect(() => {
    sectionsRef.current = sections;
  }, [sections]);

  // Phase 3 P3-E (#65): the installed app's icon badge mirrors this
  // bell's unread count. Every path that moves the number — first
  // paint, the light poll, this tab's mark-read actions — lands in
  // `unread`, so this one effect keeps the icon in step.
  useEffect(() => {
    syncAppBadge(unread);
  }, [unread]);

  // Fix round F4: the state generation. Every path that applies state
  // advances it; async responses carry the generation they were
  // requested at and apply only while it is still current.
  const epochRef = useRef(0);
  // Fix round S-A: mirrors ReminderDoneButton's busyRef — while a
  // mark-all save is in flight, further mark-all clicks are ignored.
  // F3 reads it too: server props that arrive during the flight are
  // dropped (they predate the save; the next render or poll is fresher).
  const busyRef = useRef(false);
  // Fix round F3: the server props this state has already absorbed.
  const appliedPropsRef = useRef(serverSections);

  function applyPolledUnread(next: number) {
    // Applying a snapshot advances the generation (F4): anything
    // requested before this moment is now older than the screen.
    epochRef.current += 1;
    const reduced =
      document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (shouldPopUnreadBadge(baselineRef.current, next, "poll", reduced)) {
      setPopSeq((n) => n + 1);
    }
    baselineRef.current = next;
    setUnread(next);
  }

  function applyLocalUnread(next: number) {
    baselineRef.current = next;
    setUnread(next);
  }

  // Fix round F3: when the layout re-renders with fresh sections (an
  // action elsewhere on the page ends in router.refresh()), the bell
  // adopts them — the pre-batch component derived everything from
  // props on every render, and freezing the first paint until the next
  // poll was a regression.
  useEffect(() => {
    if (serverSections === appliedPropsRef.current) return;
    if (busyRef.current) return; // dropped on purpose — see busyRef above
    appliedPropsRef.current = serverSections;
    epochRef.current += 1;
    setSections(serverSections);
    applyLocalUnread(notificationUnreadTotal(serverSections));
  }, [serverSections]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: globalThis.MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open ]);

  // User activity drives the poll's idle back-off.
  useEffect(() => {
    lastActivityRef.current = Date.now();
    function bump() {
      lastActivityRef.current = Date.now();
    }
    window.addEventListener("pointerdown", bump);
    window.addEventListener("keydown", bump);
    return () => {
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("keydown", bump);
    };
  }, []);

  // Light count-only poll: badge freshness without refetching the feed.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    function schedule(delay: number) {
      timer = window.setTimeout(() => void tick(), delay);
    }
    async function tick() {
      if (cancelled) return;
      if (!document.hidden) {
        const requestEpoch = epochRef.current;
        try {
          const res = await fetch("/api/notifications/count", { headers: { accept: "application/json" } });
          if (res.ok) {
            const data = (await res.json()) as { unread?: unknown };
            // F4: a local action landed while this poll was in flight —
            // its count is older than the screen; drop it.
            if (!cancelled && typeof data.unread === "number" && responseIsCurrent(requestEpoch, epochRef.current)) {
              applyPolledUnread(data.unread);
            }
          }
        } catch {
          // Keep the last known count; the next tick retries.
        }
      }
      if (cancelled) return;
      schedule(Date.now() - lastActivityRef.current >= IDLE_AFTER_MS ? IDLE_POLL_MS : POLL_MS);
    }
    function onVisibility() {
      if (document.hidden || cancelled) return;
      if (timer !== undefined) window.clearTimeout(timer);
      schedule(1_000);
    }
    document.addEventListener("visibilitychange", onVisibility);
    schedule(POLL_MS);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  async function refreshFeed() {
    const requestEpoch = epochRef.current;
    try {
      const res = await fetch("/api/notifications/feed", { headers: { accept: "application/json" } });
      if (!res.ok) return;
      const data = (await res.json()) as { sections?: NotificationSection[] };
      // F4: a local action landed while the feed was in flight — the
      // response is older than the screen; drop it.
      if (!responseIsCurrent(requestEpoch, epochRef.current)) return;
      if (Array.isArray(data.sections)) {
        epochRef.current += 1;
        setSections(data.sections);
        applyLocalUnread(notificationUnreadTotal(data.sections));
      }
    } catch {
      // Keep the last known feed.
    }
  }

  function toggleOpen() {
    if (!open) void refreshFeed();
    setOpen((prev) => !prev);
  }

  async function markAllRead() {
    // S-A: a second click while the save is in flight is ignored — a
    // double save could otherwise race its own failure toast.
    if (busyRef.current) return;
    const previous = sections;
    if (notificationUnreadTotal(previous) === 0) return;
    busyRef.current = true;
    // P2-D #33 instant-show: flip first, save behind it. The flip is a
    // local action, so it advances the generation (F4): any poll or
    // feed response gathered before the click can no longer apply.
    epochRef.current += 1;
    const flipped = sectionsWithAllItemsRead(previous);
    setSections(flipped);
    applyLocalUnread(0);
    let saved = false;
    try {
      // Micro-round: send the keys of the sections exactly as they
      // stand on screen now (the full lists, not just the displayed
      // five). The endpoint marks only their intersection with the
      // server's own current feed for this user — an item that
      // arrived after this snapshot stays unread, and nothing
      // outside this user's feed can be marked.
      const itemKeys = previous.flatMap((s) => s.items.map((i) => notificationItemKey(s.key, i)));
      const res = await fetch("/api/notifications/mark-all-read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemKeys }),
      });
      saved = res.ok;
    } catch {
      saved = false;
    }
    busyRef.current = false;
    if (saved) {
      // The save completing advances the generation again (F4):
      // responses gathered during the flight predate the save.
      epochRef.current += 1;
      return;
    }
    // Failure: restore the pre-click state — unless a newer state has
    // already replaced the flipped one — and say so with an error toast
    // (which also plays the soft alert, per P2-C #37). The rollback
    // does NOT advance the generation: it restores the pre-click
    // state, and responses gathered during the flight reflect the
    // server's unchanged truth, which is exactly that state.
    if (shouldRollbackMarkAll(sectionsRef.current, flipped)) {
      setSections(previous);
      applyLocalUnread(notificationUnreadTotal(previous));
    }
    showToast({
      message: "Could not mark all read. Your unread items are unchanged — try again.",
      kind: "error",
    });
  }

  function onItemClick(section: NotificationSection, item: NotificationItem) {
    if (item.read !== true) {
      // Fire and forget (keepalive): the row is written while navigation proceeds.
      void fetch("/api/notifications/mark-read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemKey: notificationItemKey(section.key, item) }),
        keepalive: true,
      }).catch(() => {});
      // F2: match by the item's read-state key, not its href — two
      // items can share an href and must flip independently.
      const clickedKey = notificationItemKey(section.key, item);
      const next = sections.map((s) =>
        s.key !== section.key
          ? s
          : {
              ...s,
              items: s.items.map((i) => (notificationItemKey(s.key, i) === clickedKey ? { ...i, read: true } : i)),
            },
      );
      epochRef.current += 1;
      setSections(next);
      applyLocalUnread(notificationUnreadTotal(next));
    }
    setOpen(false);
  }

  return (
    <div className="notif-bell" ref={ref}>
      <button
        type="button"
        className="topbar-icon-btn"
        aria-label={unread > 0 ? `${unread} unread notifications` : "Notifications"}
        title="Notifications"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggleOpen}
      >
        <BellIcon size={16} />
        {unread > 0 ? (
          <span key={popSeq} className={popSeq > 0 ? "notif-badge notif-badge-pop" : "notif-badge"}>
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="notif-panel" role="menu">
          <PushAlertsToggle />
          {unread > 0 ? (
            <div className="notif-panel-head">
              <button type="button" className="btn-link small" onClick={() => void markAllRead()}>
                Mark all read
              </button>
            </div>
          ) : null}
          {sections.length === 0 ? (
            <p className="faint small" style={{ padding: "8px 12px" }}>
              Nothing needs attention right now.
            </p>
          ) : (
            sections.map((section) => (
              <div key={section.key} className="notif-section">
                <div className="notif-section-head">
                  <span>
                    {section.label} · {section.count}
                  </span>
                  <Link href={section.href} className="btn-link small" onClick={() => setOpen(false)}>
                    See all →
                  </Link>
                </div>
                {notificationDisplayedItems(section).map((item) => (
                  <Link
                    key={notificationItemKey(section.key, item)}
                    href={item.href}
                    className={item.read === true ? "notif-item" : "notif-item notif-item-unread"}
                    onClick={() => onItemClick(section, item)}
                  >
                    {item.read === true ? null : <span className="notif-dot" aria-hidden="true" />}
                    {item.label}
                  </Link>
                ))}
                {notificationMoreCount(section) > 0 ? (
                  <div className="small faint" style={{ padding: "2px 12px 6px" }}>
                    +{notificationMoreCount(section)} more
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
