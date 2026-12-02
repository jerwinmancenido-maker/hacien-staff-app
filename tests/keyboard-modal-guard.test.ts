// Phase 3 fix round (F5): the printable shortcuts and the finder
// opener must not fire while a modal dialog is open.
//
// Before the fix, KeyboardShortcuts guarded typing targets and
// modifiers but not open dialogs: "/" focused the top-bar search
// behind a modal's backdrop, "?" stacked the shortcut help over it,
// and ⌘K could open the palette UNDER the help dialog (the first Esc
// then closed the hidden palette instead of the visible dialog).
// Detection is one shared helper — isModalDialogOpen in
// src/lib/keyboard.ts — keyed on the marker every modal in the app
// renders: role dialog/alertdialog with aria-modal="true".

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODAL_DIALOG_SELECTOR, isModalDialogOpen } from "@/lib/keyboard";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("F5 modal-dialog detection", () => {
  it("is open when a dialog-matching element exists, closed otherwise", () => {
    expect(isModalDialogOpen({ querySelector: () => ({}) })).toBe(true);
    expect(isModalDialogOpen({ querySelector: () => null })).toBe(false);
  });

  it("asks for both dialog roles with aria-modal — the marker every app modal renders", () => {
    let seen = "";
    isModalDialogOpen({
      querySelector: (selector: string) => {
        seen = selector;
        return null;
      },
    });
    expect(seen).toBe(MODAL_DIALOG_SELECTOR);
    expect(seen).toContain('[role="dialog"]');
    expect(seen).toContain('[role="alertdialog"]');
    expect(seen).toContain('aria-modal="true"');
  });

  it("never throws on a missing or broken document", () => {
    expect(isModalDialogOpen(null)).toBe(false);
    expect(isModalDialogOpen(undefined)).toBe(false);
    expect(
      isModalDialogOpen({
        querySelector: () => {
          throw new Error("no DOM");
        },
      }),
    ).toBe(false);
  });
});

describe("F5 shortcut wiring", () => {
  it("the printable shortcuts check for an open modal before firing", () => {
    const shortcuts = read("src/components/KeyboardShortcuts.tsx");
    expect(shortcuts).toContain("isModalDialogOpen(document)");
  });

  it("the finder opener checks for an open modal before opening", () => {
    const palette = read("src/components/FinderPalette.tsx");
    expect(palette).toContain("isModalDialogOpen(document)");
  });
});
