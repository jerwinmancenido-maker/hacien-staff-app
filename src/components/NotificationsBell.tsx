"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BellIcon } from "./Icons";
import {
  notificationItemKey,
  notificationUnreadTotal,
  shouldPopUnreadBadge,
  type NotificationItem,
  type NotificationSection,
} from "@/lib/notification-types";

const POLL_MS = 60_000;
const IDLE_AFTER_MS = 30 * 60_000;
const IDLE_POLL_MS = 5 * 60_000;

/**
 * S-57: the topbar bell — counts and links, no new page.
 * Phase 2 P2-A: the badge counts UNREAD items. Read state is per user
 * (NotificationRead rows, keyed by section + item href). A light
 * count-only poll keeps the badge fresh — every 60s while the tab is
 * visible, no fetches while hidden, backing off to 5 min after 30 min
 * without interaction. The full feed loads only when the panel opens;
 * the server-rendered sections are the initial paint.
 * Phase 2 P2-B: a poll-driven INCREASE plays one pop beat on the badge
 * (the number bump of #50 is the same beat). Decreases, first paint,
 * panel open/close and this tab's own mark-read actions stay silent,
 * and reduced motion suppresses the beat. See shouldPopUnreadBadge.
 */
export function NotificationsBell({ sections: initialSections }: { sections: NotificationSection[] }) {
  const [sections, setSections] = useState(initialSections);
  const [unread, setUnread] = useState(() => notificationUnreadTotal(initialSections));
  const [open, setOpen] = useState(false);
  const [popSeq, setPopSeq] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const lastActivityRef = useRef(0);
  // P2-B: the last unread value the user has been shown — the baseline a
  // polled value is compared against. Every path that changes the badge
  // (poll, feed refresh, this tab's mark-read actions) moves the baseline,
  // so only a genuine poll-driven rise above what was last shown can pop.
  const baselineRef = useRef(notificationUnreadTotal(initialSections));

  function applyPolledUnread(next: number) {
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
        try {
          const res = await fetch("/api/notifications/count", { headers: { accept: "application/json" } });
          if (res.ok) {
            const data = (await res.json()) as { unread?: unknown };
            if (!cancelled && typeof data.unread === "number") applyPolledUnread(data.unread);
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
    try {
      const res = await fetch("/api/notifications/feed", { headers: { accept: "application/json" } });
      if (!res.ok) return;
      const data = (await res.json()) as { sections?: NotificationSection[] };
      if (Array.isArray(data.sections)) {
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
    const itemKeys = sections.flatMap((s) => s.items.map((i) => notificationItemKey(s.key, i.href)));
    try {
      const res = await fetch("/api/notifications/mark-all-read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemKeys }),
      });
      if (!res.ok) return;
    } catch {
      return;
    }
    const next = sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, read: true })) }));
    setSections(next);
    applyLocalUnread(0);
  }

  function onItemClick(section: NotificationSection, item: NotificationItem) {
    if (item.read !== true) {
      // Fire and forget (keepalive): the row is written while navigation proceeds.
      void fetch("/api/notifications/mark-read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemKey: notificationItemKey(section.key, item.href) }),
        keepalive: true,
      }).catch(() => {});
      const next = sections.map((s) =>
        s.key !== section.key
          ? s
          : { ...s, items: s.items.map((i) => (i.href === item.href ? { ...i, read: true } : i)) },
      );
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
                {section.items.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={item.read === true ? "notif-item" : "notif-item notif-item-unread"}
                    onClick={() => onItemClick(section, item)}
                  >
                    {item.read === true ? null : <span className="notif-dot" aria-hidden="true" />}
                    {item.label}
                  </Link>
                ))}
                {section.count > section.items.length ? (
                  <div className="small faint" style={{ padding: "2px 12px 6px" }}>
                    +{section.count - section.items.length} more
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
