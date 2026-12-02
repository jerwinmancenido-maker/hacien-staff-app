import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FINDER_OPEN_EVENT, SEARCH_FOCUS_EVENT, isTypingTarget } from "@/lib/keyboard";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("P3-F typing guard (#62)", () => {
  it("treats inputs, textareas, selects and content-editables as typing", () => {
    expect(isTypingTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingTarget({ tagName: "input" })).toBe(true);
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("lets shortcuts fire from plain page surfaces", () => {
    expect(isTypingTarget({ tagName: "BODY" })).toBe(false);
    expect(isTypingTarget({ tagName: "A" })).toBe(false);
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: false })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(undefined)).toBe(false);
    expect(isTypingTarget({})).toBe(false);
  });

  it("uses distinct event names for the finder and the search focus", () => {
    expect(FINDER_OPEN_EVENT).not.toBe(SEARCH_FOCUS_EVENT);
  });
});

describe("P3-F one search core (#61)", () => {
  const groups = read("src/app/(app)/search/groups.ts");
  const page = read("src/app/(app)/search/page.tsx");
  const route = read("src/app/api/search/route.ts");

  it("the /search page renders from the shared core, not its own list calls", () => {
    expect(page).toContain('getTopSearchResults } from "./groups"');
    expect(page).not.toContain("listPurchaseOrdersView");
    expect(page).not.toContain("listQuotesView");
  });

  it("the palette route runs the same core for the signed-in user", () => {
    expect(route).toContain('getTopSearchResults } from "@/app/(app)/search/groups"');
    expect(route).toContain("getCurrentUser");
    expect(route).toContain("status: 401");
    expect(route).toContain("getTopSearchResults(q, user)");
  });

  it("the cost fence lives in the shared core: PO amount only when the view hands a subtotal back", () => {
    expect(groups).toContain("listPurchaseOrdersView({ q }, user)");
    expect(groups).toContain("amount: r.subtotal ? formatPeso(r.subtotal) : undefined");
  });
});

describe("P3-F palette + shortcuts wiring", () => {
  const palette = read("src/components/FinderPalette.tsx");
  const topbar = read("src/components/TopbarSearch.tsx");
  const shortcuts = read("src/components/KeyboardShortcuts.tsx");
  const layout = read("src/app/(app)/layout.tsx");

  it("the palette owns the ⌘K hotkey and reads /api/search", () => {
    expect(palette).toContain('e.key.toLowerCase() !== "k"');
    expect(palette).toContain("/api/search?q=");
    expect(palette).toContain("FINDER_OPEN_EVENT");
    expect(palette).toContain("if (!open) return null");
  });

  it("the top-bar box no longer owns ⌘K; it opens the palette on click and focuses on the / event", () => {
    expect(topbar).not.toContain('toLowerCase() !== "k"');
    expect(topbar).toContain("SEARCH_FOCUS_EVENT");
    expect(topbar).toContain("FINDER_OPEN_EVENT");
  });

  it("row navigation stays held out: no arrow-key handling in the palette", () => {
    expect(palette).not.toContain("ArrowDown");
    expect(palette).not.toContain("ArrowUp");
    expect(shortcuts).not.toContain("ArrowDown");
  });

  it("the printable shortcuts are typing-guarded", () => {
    expect(shortcuts).toContain("isTypingTarget");
    expect(shortcuts).toContain('e.key === "/"');
    expect(shortcuts).toContain('e.key === "?"');
    expect(shortcuts).toContain("SEARCH_FOCUS_EVENT");
  });

  it("the help dialog lists exactly the shortcuts that exist", () => {
    expect(shortcuts).toContain("Open the finder");
    expect(shortcuts).toContain("Jump to the search box");
    expect(shortcuts).toContain("Close a dialog, menu or panel");
    expect(shortcuts).toContain("Show this shortcut help");
    // No aspirational entries for the held-out row navigation.
    expect(shortcuts).not.toContain("Move through rows");
    expect(shortcuts).not.toContain("J K");
  });

  it("the app layout mounts both new components", () => {
    expect(layout).toContain("<FinderPalette />");
    expect(layout).toContain("<KeyboardShortcuts />");
  });
});
