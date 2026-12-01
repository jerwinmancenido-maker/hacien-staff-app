import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Fix round on #52 (Release 16 additions): three defects in the
// dirty-tracking wiring that the pure core in dirty-forms.test.ts
// cannot see — the compare was only ever scheduled from input/change
// events, the save-success path forced the form clean without
// re-comparing, and the sign-out bypass never reset. These are
// wiring tests in the repo's established source-assertion style
// (same pattern as the account-menu and session-expired wiring
// suites): each assertion names the mechanism the fix must have.

const hook = readFileSync(join(process.cwd(), "src/components/useFormAction.ts"), "utf8");
const menu = readFileSync(join(process.cwd(), "src/components/AccountMenu.tsx"), "utf8");
const quoteEditor = readFileSync(join(process.cwd(), "src/components/docs/QuoteEditor.tsx"), "utf8");
const itemForm = readFileSync(join(process.cwd(), "src/components/ItemForm.tsx"), "utf8");
const poEditor = readFileSync(join(process.cwd(), "src/components/purchasing/PoEditor.tsx"), "utf8");
const customerForm = readFileSync(join(process.cwd(), "src/app/(app)/customers/CustomerForm.tsx"), "utf8");
const supplierForm = readFileSync(join(process.cwd(), "src/app/(app)/suppliers/SupplierForm.tsx"), "utf8");

describe("A-1: click-only edits schedule the dirty compare", () => {
  it("the tracked form listens for click, not only input/change", () => {
    expect(hook).toMatch(/addEventListener\("click", scheduleCheck\)/);
  });

  it("a MutationObserver on the form subtree feeds the same deferred compare", () => {
    // Keyboard picks in SearchPicker (Enter) and row add/remove change
    // the form's DOM without a click the form sees; the observer is
    // the catch-all. The compare itself is read-only, so the observer
    // cannot retrigger itself.
    expect(hook).toMatch(/new MutationObserver\(scheduleCheck\)/);
    expect(hook).toMatch(/\.observe\(form, \{[^}]*childList: true/);
  });

  it("the observer is disconnected when the form detaches", () => {
    expect(hook).toMatch(/formObserver\.current\?\.disconnect\(\)/);
  });
});

describe("B-1: a successful save re-compares instead of forcing clean", () => {
  // The re-baseline effect: from its ref declaration to its deps array.
  const start = hook.indexOf("const rebaselined");
  const end = hook.indexOf("}, [state, submitted", start);
  const effect = hook.slice(start, end);

  it("the re-baseline effect exists and is the text under test", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(effect).toContain("submittedSnapshot.current");
  });

  it("after re-baselining it runs the compare against the current form", () => {
    expect(effect).toMatch(/checkDirty\(\)/);
  });

  it("it does not force the form clean (in-flight edits must stay dirty)", () => {
    expect(effect).not.toMatch(/setDirty\(formId, false\)/);
  });
});

describe("m3: the sign-out bypass covers exactly one submit", () => {
  const start = menu.indexOf("function onSignOutSubmit");
  const fn = menu.slice(start, menu.indexOf("\n  }", start));

  it("the submit handler spends the bypass as it lets the submit through", () => {
    expect(start).toBeGreaterThan(-1);
    expect(fn).toMatch(/signOutConfirmed\.current = false/);
  });
});

describe("m1: a form reset re-baselines (QuoteEditor's mount reset)", () => {
  it("the tracked form listens for the reset event", () => {
    expect(hook).toMatch(/addEventListener\("reset", scheduleRebaseline\)/);
  });

  it("the reset path re-captures the baseline from the form's current entries", () => {
    expect(hook).toMatch(/baseline\.current = trackedFormSnapshot\(form\)/);
  });
});

describe("m2: submit-time instruction flags are exempt from tracking", () => {
  it("the hook's snapshots skip fields marked data-dirty-exempt", () => {
    expect(hook).toMatch(/querySelectorAll\("\[data-dirty-exempt\]\[name\]"\)/);
  });

  it("QuoteEditor's imperative flag inputs carry the exemption", () => {
    expect(quoteEditor).toMatch(/name="alsoMarkSent"[^>]*data-dirty-exempt/);
    expect(quoteEditor).toMatch(/name="alsoMarkSentConfirmed"[^>]*data-dirty-exempt/);
    expect(quoteEditor).toMatch(/name="confirmDuplicateName"[^>]*data-dirty-exempt/);
  });

  it("the census twins carry it too — every ref-set confirm flag in a tracked form", () => {
    // Class closure (micro-fix round): a census of all 26 tracked
    // editors for the QuoteEditor condition — a hidden flag whose
    // value code sets by ref in the confirm click, just before
    // requestSubmit, and that React restores after the save — found
    // the identical pattern in three more forms, plus PoEditor's
    // drift twin. Unexempted, each strands the same phantom dirty:
    // the post-save baseline holds the submitted "1" while the live
    // field reads "" (or is gone with the warning block).
    expect(itemForm).toMatch(/name="confirmDuplicateName"[^>]*data-dirty-exempt/);
    expect(customerForm).toMatch(/name="confirmDuplicateName"[^>]*data-dirty-exempt/);
    expect(supplierForm).toMatch(/name="confirmDuplicateName"[^>]*data-dirty-exempt/);
    expect(poEditor).toMatch(/name="confirmDriftWarning"[^>]*data-dirty-exempt/);
  });
});
