import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shouldPopUnreadBadge } from "@/lib/notification-types";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

describe("P2-B bell pop trigger (#49/#50)", () => {
  it("pops on a poll-driven increase", () => {
    expect(shouldPopUnreadBadge(2, 3, "poll")).toBe(true);
    expect(shouldPopUnreadBadge(0, 1, "poll")).toBe(true);
    expect(shouldPopUnreadBadge(99, 120, "poll")).toBe(true);
  });

  it("stays silent on a decrease and on an unchanged count", () => {
    expect(shouldPopUnreadBadge(3, 2, "poll")).toBe(false);
    expect(shouldPopUnreadBadge(3, 0, "poll")).toBe(false);
    expect(shouldPopUnreadBadge(3, 3, "poll")).toBe(false);
    expect(shouldPopUnreadBadge(0, 0, "poll")).toBe(false);
  });

  it("never pops on first paint (no baseline established yet)", () => {
    expect(shouldPopUnreadBadge(null, 5, "poll")).toBe(false);
    expect(shouldPopUnreadBadge(null, 0, "poll")).toBe(false);
  });

  it("reduced motion suppresses the pop; the number still updates", () => {
    expect(shouldPopUnreadBadge(2, 5, "poll", true)).toBe(false);
    expect(shouldPopUnreadBadge(2, 5, "poll", false)).toBe(true);
  });

  it("a same-tab local change never pops — mark-all-read included", () => {
    // Mark-all drives the count DOWN to 0 locally; even a local rise
    // (feed refresh surfacing more unread) must not pop — only polls do.
    expect(shouldPopUnreadBadge(4, 0, "local")).toBe(false);
    expect(shouldPopUnreadBadge(0, 4, "local")).toBe(false);
  });

  it("the component routes only the poll through the pop check", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    expect(bell).toContain('shouldPopUnreadBadge(baselineRef.current, next, "poll", reduced)');
    expect(bell).toContain("applyPolledUnread(data.unread)");
    // Mark-all, item click and feed refresh go through the silent local path.
    expect(bell).toContain("applyLocalUnread(0)");
    expect(bell).toContain("applyLocalUnread(notificationUnreadTotal(next))");
    expect(bell).toContain("applyLocalUnread(notificationUnreadTotal(data.sections))");
    // Reduced motion is read the same way as CountUpPeso: the in-app
    // data-motion switch OR the OS media setting.
    expect(bell).toContain('document.documentElement.dataset.motion === "reduce"');
    expect(bell).toContain('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
    // The pop replays by remounting the badge under a fresh key.
    expect(bell).toContain("key={popSeq}");
    expect(bell).toContain('"notif-badge notif-badge-pop"');
  });

  it("the pop is one badge-only beat on a motion token, transform only", () => {
    const css = src("src/app/globals.css");
    expect(css).toContain("@keyframes notif-badge-pop");
    expect(css).toContain("animation: notif-badge-pop var(--motion-base) var(--motion-ease) both;");
    // The keyframes move nothing but the badge's own scale — no layout
    // shift, and no bell wiggle/shake keyframes exist anywhere.
    const popBlock = css.slice(css.indexOf("@keyframes notif-badge-pop"), css.indexOf(".notif-panel"));
    expect(popBlock).toContain("transform: scale(1.3)");
    expect(popBlock).not.toContain("rotate");
    expect(popBlock).not.toContain("translate");
    expect(css).not.toContain("@keyframes shake");
    expect(css).not.toContain("@keyframes wiggle");
    // The animation only exists inside the no-preference media gate.
    expect(css).toContain("@media (prefers-reduced-motion: no-preference) {\n  .notif-badge-pop {");
  });
});
