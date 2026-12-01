import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { offlineNoticeReducer } from "@/lib/offline-notice";
import { dragEndsAt, filesFromDrop } from "@/lib/file-drop";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx") || p.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("P2-I #51 offline notice", () => {
  it("the offline notice persists — no event but coming back online moves it on", () => {
    expect(offlineNoticeReducer("online", "went-offline")).toBe("offline");
    // The back-online timeout must never clear the offline notice.
    expect(offlineNoticeReducer("offline", "expire")).toBe("offline");
    expect(offlineNoticeReducer("offline", "went-offline")).toBe("offline");
  });

  it("coming back online swaps the notice for the brief back-online note, which then expires", () => {
    expect(offlineNoticeReducer("offline", "came-online")).toBe("back");
    expect(offlineNoticeReducer("back", "expire")).toBe("online");
  });

  it("a stray online event earns no back-online note, and dropping offline again re-raises the notice", () => {
    expect(offlineNoticeReducer("online", "came-online")).toBe("online");
    expect(offlineNoticeReducer("back", "went-offline")).toBe("offline");
  });

  it("the component listens to the browser events (no polling) and the layout mounts it", () => {
    const c = src("src/components/OfflineNotice.tsx");
    expect(c).toContain('addEventListener("offline"');
    expect(c).toContain('addEventListener("online"');
    expect(c).toContain("navigator.onLine");
    expect(c).not.toContain("setInterval");
    // The timeout exists only for the back-online note.
    expect(c).toContain('state !== "back"');
    expect(src("src/app/(app)/layout.tsx")).toContain("<OfflineNotice />");
  });
});

describe("P2-I #54 drop-zone glow", () => {
  it("a drop keeps every file on a multi-file input and only the first on a single-file one", () => {
    const a = { name: "a.pdf" };
    const b = { name: "b.pdf" };
    expect(filesFromDrop([a, b], true)).toEqual([a, b]);
    expect(filesFromDrop([a, b], false)).toEqual([a]);
    expect(filesFromDrop([a, b])).toEqual([a]);
    expect(filesFromDrop([], true)).toEqual([]);
  });

  it("dragleave only ends the drag when the pointer truly left the surface", () => {
    const child = {} as Node;
    const outside = {} as Node;
    const surface = { contains: (n: Node | null) => n === child };
    expect(dragEndsAt(surface, child)).toBe(false); // moved onto a child
    expect(dragEndsAt(surface, outside)).toBe(true);
    expect(dragEndsAt(surface, null)).toBe(true); // left the window
  });

  it("the shared FileInput is the drop zone: glow while dragging over, drop feeds the pick path", () => {
    const c = src("src/components/FileInput.tsx");
    expect(c).toContain("onDragOver");
    expect(c).toContain("onDragLeave");
    expect(c).toContain("onDrop");
    expect(c).toContain("file-input-dragging");
    expect(c).toContain("filesFromDrop");
    // Dropped files go through the same update() as picked ones.
    expect(c).toContain("update(dropped)");
    const css = src("src/app/globals.css");
    expect(css).toContain(".file-input-dragging");
    expect(css).toMatch(/\.file-input-dragging \{[^}]*outline:[^}]*var\(--blue\)/);
    // Outline only — no border/padding change, so no layout shift.
    expect(css).not.toMatch(/\.file-input-dragging \{[^}]*border:/);
  });
});

describe("P2-I #53 live relative times", () => {
  it("the app's relative label re-renders on a minute tick and carries the exact time on hover", () => {
    const card = src("src/app/(app)/settings/AccessReviewCard.tsx");
    expect(card).toContain("setInterval");
    expect(card).toContain("60_000");
    expect(card).toContain("title={lastReviewedAt ? `Reviewed on ${formatDateTime(lastReviewedAt)}` : undefined}");
  });

  it("print surfaces never import the live-time or notice pieces (prints keep exact dates)", () => {
    const printFiles = walk(join(root, "src/lib/print")).concat(
      walk(join(root, "src/components")).filter((p) => p.toLowerCase().includes("print")),
    );
    expect(printFiles.length).toBeGreaterThan(0);
    for (const f of printFiles) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toContain("OfflineNotice");
      expect(text).not.toContain("access-review");
      expect(text).not.toContain("file-drop");
    }
  });
});

describe("P2-I #39 bulk actions — census-pinned shape", () => {
  it("mark-all-read is ONE request carrying the client's snapshot keys; the server marks only their intersection with its own feed", () => {
    const bell = src("src/components/NotificationsBell.tsx");
    const region = bell.slice(bell.indexOf("async function markAllRead"), bell.indexOf("async function markAllRead") + 1600);
    expect(region).toContain("/api/notifications/mark-all-read");
    // Micro-round: the ONE bulk request carries the keys of the
    // sections on the client's screen (its snapshot) — still never a
    // per-item loop. This supersedes the fix-round F1 pin ("no
    // client-built key list; the server marks its whole current
    // feed"): that shape also marked items which arrived after the
    // user's last view, unseen. The intersection restores snapshot
    // semantics WITH server validation — a key outside the caller's
    // own current feed is ignored, so nothing foreign can be marked.
    expect(region).toContain("itemKeys");
    expect(region).not.toContain("for (");
    // Exactly one call site for the bulk endpoint in the whole client.
    expect(bell.split("mark-all-read").length - 1).toBe(1);
    const route = src("src/app/api/notifications/mark-all-read/route.ts");
    expect(route).toContain("getNotifications(user)");
    expect(route).toContain("markAllKeyIntersection");
    const lib = src("src/lib/notification-reads.ts");
    expect(lib).toContain("markAllNotificationsRead");
  });

  it("the CSV import ends in ONE summary message, not one per row", () => {
    const form = src("src/components/ItemsImportForm.tsx");
    expect(form).toContain('state.stage === "done"');
    expect(form).toContain("state.message");
    expect(form).toContain("Batch ID");
  });

  it("no multi-select bulk executor exists in the client (nothing fires an action per selected row)", () => {
    const files = walk(join(root, "src/components")).concat(walk(join(root, "src/app")));
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toContain("selectedIds");
      expect(text).not.toContain("toggleSelect");
    }
  });
});
