import { describe, expect, it } from "vitest";
import { createDirtyRegistry, snapshotEntries, snapshotsEqual } from "@/lib/dirty-forms";

// #52 (sign-out heads-up): the pure core — snapshot compare + registry.
describe("snapshot compare", () => {
  const snap = (entries: [string, unknown][]) => snapshotEntries(entries);

  it("identical entries are equal", () => {
    const a = snap([
      ["name", "ACME"],
      ["terms", "COD"],
    ]);
    const b = snap([
      ["name", "ACME"],
      ["terms", "COD"],
    ]);
    expect(snapshotsEqual(a, b)).toBe(true);
  });

  it("a changed value is dirty", () => {
    const a = snap([["name", "ACME"]]);
    const b = snap([["name", "ACME Corp"]]);
    expect(snapshotsEqual(a, b)).toBe(false);
  });

  it("an added or removed field is dirty", () => {
    const a = snap([["name", "ACME"]]);
    const b = snap([
      ["name", "ACME"],
      ["tin", "123"],
    ]);
    expect(snapshotsEqual(a, b)).toBe(false);
    expect(snapshotsEqual(b, a)).toBe(false);
  });

  it("change-then-revert is clean", () => {
    const baseline = snap([
      ["name", "ACME"],
      ["terms", "COD"],
    ]);
    const edited = snap([
      ["name", "ACME Corp"],
      ["terms", "COD"],
    ]);
    const reverted = snap([
      ["name", "ACME"],
      ["terms", "COD"],
    ]);
    expect(snapshotsEqual(baseline, edited)).toBe(false);
    expect(snapshotsEqual(baseline, reverted)).toBe(true);
  });

  it("repeated fields compare as an ordered value list", () => {
    const a = snap([
      ["tag", "x"],
      ["tag", "y"],
    ]);
    const same = snap([
      ["tag", "x"],
      ["tag", "y"],
    ]);
    const reordered = snap([
      ["tag", "y"],
      ["tag", "x"],
    ]);
    const dropped = snap([["tag", "x"]]);
    expect(snapshotsEqual(a, same)).toBe(true);
    expect(snapshotsEqual(a, reordered)).toBe(false);
    expect(snapshotsEqual(a, dropped)).toBe(false);
  });

  it("field order in the form does not matter", () => {
    const a = snap([
      ["name", "ACME"],
      ["terms", "COD"],
    ]);
    const b = snap([
      ["terms", "COD"],
      ["name", "ACME"],
    ]);
    expect(snapshotsEqual(a, b)).toBe(true);
  });

  it("a file pick compares by name and size", () => {
    const a = snap([["attachment", { name: "po.pdf", size: 1200 }]]);
    const same = snap([["attachment", { name: "po.pdf", size: 1200 }]]);
    const other = snap([["attachment", { name: "po.pdf", size: 3400 }]]);
    expect(snapshotsEqual(a, same)).toBe(true);
    expect(snapshotsEqual(a, other)).toBe(false);
  });
});

describe("dirty registry", () => {
  it("starts clean; setDirty flips per-form and overall state", () => {
    const r = createDirtyRegistry();
    r.register("form-a");
    expect(r.isDirty("form-a")).toBe(false);
    expect(r.isAnyDirty()).toBe(false);
    r.setDirty("form-a", true);
    expect(r.isDirty("form-a")).toBe(true);
    expect(r.isAnyDirty()).toBe(true);
    r.setDirty("form-a", false);
    expect(r.isAnyDirty()).toBe(false);
  });

  it("two forms: one dirty is enough; cleaning it clears the whole", () => {
    const r = createDirtyRegistry();
    r.register("a");
    r.register("b");
    r.setDirty("b", true);
    expect(r.isDirty("a")).toBe(false);
    expect(r.isDirty("b")).toBe(true);
    expect(r.isAnyDirty()).toBe(true);
    r.setDirty("b", false);
    expect(r.isAnyDirty()).toBe(false);
  });

  it("unregister on unmount drops the form's dirty flag", () => {
    const r = createDirtyRegistry();
    r.register("a");
    r.setDirty("a", true);
    expect(r.isAnyDirty()).toBe(true);
    r.unregister("a");
    expect(r.isDirty("a")).toBe(false);
    expect(r.isAnyDirty()).toBe(false);
  });

  it("subscribers are notified on change, not on no-ops, and can unsubscribe", () => {
    const r = createDirtyRegistry();
    let calls = 0;
    const off = r.subscribe(() => {
      calls += 1;
    });
    r.register("a");
    expect(calls).toBe(1);
    r.setDirty("a", true);
    expect(calls).toBe(2);
    r.setDirty("a", true);
    expect(calls).toBe(2);
    off();
    r.setDirty("a", false);
    expect(calls).toBe(2);
  });
});
