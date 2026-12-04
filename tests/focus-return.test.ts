// Focus return on dialog/panel close (Step 5 finding 1648): Escape-closing
// a Modal or the notifications panel dropped focus to <body> instead of
// returning it to the element that opened it. The fix lives in the SHARED
// components — the docs Modal, ConfirmDialog, the Finder palette and the
// notifications bell — through one hook, useFocusReturn, so every consumer
// inherits it. These pins follow the codebase's comment-stripped source
// pattern, plus unit tests of the hook's pure trigger/restore helpers
// (structural fakes — the unit project runs in node, without a DOM).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pickFocusTrigger, restoreFocusTo } from "@/components/useFocusReturn";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function fakeEl(isConnected = true) {
  return {
    isConnected,
    focused: 0,
    focus() {
      this.focused += 1;
    },
  };
}

describe("focus return helpers (1648)", () => {
  it("picks the active element as the trigger", () => {
    const el = fakeEl();
    const body = fakeEl();
    expect(pickFocusTrigger(el, body)).toBe(el);
  });

  it("treats <body> and nothing-focused as no trigger (the fallback case)", () => {
    const body = fakeEl();
    expect(pickFocusTrigger(body, body)).toBeNull();
    expect(pickFocusTrigger(null, body)).toBeNull();
    expect(pickFocusTrigger(undefined, body)).toBeNull();
  });

  it("restores focus to a trigger that is still in the document", () => {
    const el = fakeEl();
    expect(restoreFocusTo(el)).toBe(true);
    expect(el.focused).toBe(1);
  });

  it("falls back gracefully when the trigger was removed from the DOM", () => {
    const el = fakeEl(false);
    expect(restoreFocusTo(el)).toBe(false);
    expect(el.focused).toBe(0);
  });

  it("falls back gracefully when there was no trigger", () => {
    expect(restoreFocusTo(null)).toBe(false);
    expect(restoreFocusTo(undefined)).toBe(false);
  });

  it("never throws when the trigger's focus() throws", () => {
    const el = {
      isConnected: true,
      focus() {
        throw new Error("gone");
      },
    };
    expect(restoreFocusTo(el)).toBe(false);
  });
});

describe("focus return wiring (1648) — the shared close path", () => {
  it("the shared hook captures in a layout effect and restores on close and on unmount", () => {
    const hook = stripComments(read("src/components/useFocusReturn.ts"));
    expect(hook).toContain("export function useFocusReturn");
    expect(hook).toContain("document.activeElement");
    expect(hook).toContain("restoreFocusTo(triggerRef.current)");
    // Capture runs in a layout effect, ahead of the dialogs' own
    // passive-effect focus moves.
    expect(hook).toContain("useCaptureEffect(() => {");
    expect(hook).toContain("triggerRef.current = currentTrigger()");
    // The capture effect's DEFINITION is pinned too (fix round, cold
    // finding 2): swapping useCaptureEffect to a plain passive effect
    // would break the capture-ordering guarantee while every other pin
    // stayed green, so the exact definition must appear in the source.
    expect(hook).toContain(
      'const useCaptureEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect',
    );
    // Both close shapes are covered: active turning false, and unmount.
    expect(hook).toMatch(/useEffect\(\(\) => \{\s*if \(active\) return;/);
    expect(hook).toContain("() => () => {");
  });

  it("the docs Modal (every document dialog) uses the shared hook", () => {
    const dialogs = stripComments(read("src/components/docs/Dialogs.tsx"));
    expect(dialogs).toContain('from "../useFocusReturn"');
    expect(dialogs).toContain("useFocusReturn(true)");
  });

  it("ConfirmDialog uses the shared hook keyed on its open state", () => {
    const confirm = stripComments(read("src/components/ConfirmDialog.tsx"));
    expect(confirm).toContain('from "./useFocusReturn"');
    expect(confirm).toContain("useFocusReturn(open)");
  });

  it("the Finder palette uses the shared hook keyed on its open state", () => {
    const palette = stripComments(read("src/components/FinderPalette.tsx"));
    expect(palette).toContain('from "@/components/useFocusReturn"');
    expect(palette).toContain("useFocusReturn(open)");
  });

  it("the notifications bell uses the shared hook keyed on its panel state", () => {
    const bell = stripComments(read("src/components/NotificationsBell.tsx"));
    expect(bell).toContain('from "./useFocusReturn"');
    expect(bell).toContain("useFocusReturn(open)");
  });

  it("the three Add* drawers (their own backdrop, not the Modal) use the same hook", () => {
    for (const rel of [
      "src/components/docs/AddCustomerDialog.tsx",
      "src/components/docs/AddContactDialog.tsx",
      "src/components/purchasing/AddSupplierDialog.tsx",
    ]) {
      const src = stripComments(read(rel));
      expect(src).toContain('from "@/components/useFocusReturn"');
      expect(src).toContain("useFocusReturn(open)");
    }
  });
});

describe("focus return fix round (1648) — ephemeral triggers", () => {
  // Cold finding 1: a dialog opened from a menu item got NO focus
  // return, because the focused menuitem is removed in the same commit
  // that opens the dialog, resetting focus to <body> before the
  // dialog's layout-effect capture runs. Each menu therefore focuses
  // its PERSISTENT trigger button when an item is selected, before the
  // item's action opens the dialog (the AccountMenu precedent). These
  // pins cover the menu-focus calls; the behavioural proof for the
  // ephemeral-trigger case lives in the fix round's DOM harness (the
  // repo's vitest projects are node-environment only and jsdom is not
  // a declared dependency, so no DOM test is committed — see the fix
  // report).
  it("ActionsMenu focuses its trigger button on item select, before onSelect", () => {
    const src = stripComments(read("src/components/docs/ActionsMenu.tsx"));
    expect(src).toContain("const triggerRef = useRef<HTMLButtonElement>(null)");
    expect(src).toContain("ref={triggerRef}");
    expect(src).toContain("triggerRef.current?.focus()");
    expect(src.indexOf("triggerRef.current?.focus()")).toBeLessThan(src.indexOf("i.onSelect?.()"));
  });

  it("RowMenu focuses its trigger button on item select, before the item handler", () => {
    const src = stripComments(read("src/components/RowMenu.tsx"));
    expect(src).toContain("const triggerRef = useRef<HTMLButtonElement>(null)");
    expect(src).toContain("ref={triggerRef}");
    expect(src).toContain("triggerRef.current?.focus()");
    expect(src.indexOf("triggerRef.current?.focus()")).toBeLessThan(src.indexOf("item.onClick(e)"));
  });

  it("MoreMenu focuses its trigger button on item select, before the item handler", () => {
    const src = stripComments(read("src/components/MoreMenu.tsx"));
    expect(src).toContain("const triggerRef = useRef<HTMLButtonElement>(null)");
    expect(src).toContain("ref={triggerRef}");
    expect(src).toContain("triggerRef.current?.focus()");
    expect(src.indexOf("triggerRef.current?.focus()")).toBeLessThan(src.indexOf("item.onClick(e)"));
  });

  it("SearchPicker's add row focuses the picker input before onAdd, with one-shot focus-open suppression", () => {
    const src = stripComments(read("src/components/SearchPicker.tsx"));
    // The defined return target for the Add drawers is the picker
    // input: the add row focuses it before onAdd opens the drawer.
    expect(src).toContain("inputRef.current?.focus({ preventScroll: true })");
    expect(src.indexOf("inputRef.current?.focus({ preventScroll: true })")).toBeLessThan(src.indexOf("onAdd();"));
    // ...and the input's focus-open is suppressed one shot at a time,
    // so neither the capture focus nor the drawer's restore focus
    // re-opens the panel.
    expect(src).toContain("const suppressFocusOpenRef = useRef(false)");
    expect(src).toContain("if (suppressFocusOpenRef.current) {");
    expect(src).toContain("suppressFocusOpenRef.current = true");
  });
});
