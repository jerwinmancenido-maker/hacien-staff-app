import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VIBRATE_PATTERNS, buzz, buzzError, buzzSave } from "@/lib/vibrate";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

function recorder(returnValue = true) {
  const calls: (number | number[])[] = [];
  return {
    calls,
    vibrate: (pattern: number | number[]) => {
      calls.push(pattern);
      return returnValue;
    },
  };
}

describe("vibration patterns (#57: tiny, distinct)", () => {
  it("save is one short pulse, tens of milliseconds", () => {
    expect(typeof VIBRATE_PATTERNS.save).toBe("number");
    expect(VIBRATE_PATTERNS.save as number).toBeGreaterThan(0);
    expect(VIBRATE_PATTERNS.save as number).toBeLessThanOrEqual(50);
  });

  it("error is two short pulses with a gap, distinct from save, still tiny", () => {
    const error = VIBRATE_PATTERNS.error;
    expect(Array.isArray(error)).toBe(true);
    const parts = error as number[];
    // [buzz, gap, buzz] — an even length would end on a buzz-less gap.
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBeGreaterThan(0);
    expect(parts[1]).toBeGreaterThan(0);
    expect(parts[2]).toBeGreaterThan(0);
    expect(parts.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(200);
    expect(error).not.toEqual(VIBRATE_PATTERNS.save);
  });
});

describe("vibration gating (the sound switch is the only gate)", () => {
  it("switch OFF → no vibrate call, for either kind", () => {
    const save = recorder();
    expect(buzz("save", { enabled: false, vibrate: save.vibrate })).toBe(false);
    expect(save.calls).toHaveLength(0);
    const error = recorder();
    expect(buzz("error", { enabled: false, vibrate: error.vibrate })).toBe(false);
    expect(error.calls).toHaveLength(0);
  });

  it("switch ON + save → the save pattern, once", () => {
    const rec = recorder();
    expect(buzz("save", { enabled: true, vibrate: rec.vibrate })).toBe(true);
    expect(rec.calls).toEqual([VIBRATE_PATTERNS.save]);
  });

  it("switch ON + error → the error pattern, once", () => {
    const rec = recorder();
    expect(buzz("error", { enabled: true, vibrate: rec.vibrate })).toBe(true);
    expect(rec.calls).toEqual([VIBRATE_PATTERNS.error]);
  });

  it("unsupported platform (no vibrate) → no call, no throw", () => {
    expect(buzz("save", { enabled: true, vibrate: null })).toBe(false);
    expect(buzz("error", { enabled: true, vibrate: null })).toBe(false);
    // The real default path in this (window-less) environment: the
    // switch read is off and there is no navigator — still no throw.
    expect(buzzSave()).toBe(false);
    expect(buzzError()).toBe(false);
  });

  it("a throwing or refusing vibrate is swallowed", () => {
    const throwing = () => {
      throw new Error("refused");
    };
    expect(buzz("save", { enabled: true, vibrate: throwing })).toBe(false);
    const refusing = recorder(false);
    expect(buzz("save", { enabled: true, vibrate: refusing.vibrate })).toBe(false);
    expect(refusing.calls).toHaveLength(1);
  });

  it("the gate is the sound kit's own preference read — no second switch, no second key", () => {
    const lib = src("src/lib/vibrate.ts");
    expect(lib).toContain('from "@/lib/sound"');
    expect(lib).toContain("soundEnabled()");
    expect(lib).not.toContain("localStorage");
    expect(lib).not.toContain("hacien-sound");
    expect(lib).not.toContain("setItem");
  });
});

describe("vibration wiring (one shared hook per signal, mirroring the sounds)", () => {
  it("the save buzz rides the established save-feedback point in useFormAction, beside the save pop", () => {
    const form = src("src/components/useFormAction.ts");
    const popAt = form.indexOf("playSavePop()");
    const buzzAt = form.indexOf("buzzSave()");
    expect(popAt).toBeGreaterThan(-1);
    expect(buzzAt).toBeGreaterThan(popAt);
  });

  it("the error buzz rides every error toast through the toast bus, beside the soft alert", () => {
    const toast = src("src/lib/toast.ts");
    const alertAt = toast.indexOf("playSoftAlert()");
    const buzzAt = toast.indexOf("buzzError()");
    expect(alertAt).toBeGreaterThan(-1);
    expect(buzzAt).toBeGreaterThan(alertAt);
  });

  it("no other source file calls the buzz — no scattered wiring", () => {
    const files = readdirSync(join(root, "src"), { recursive: true })
      .map((f) => String(f))
      .filter((f) => /\.tsx?$/.test(f));
    const callers = files
      .filter((f) => f !== join("lib", "vibrate.ts"))
      .filter((f) => /buzz(Save|Error)\(\)/.test(readFileSync(join(root, "src", f), "utf8")))
      .sort();
    expect(callers).toEqual([join("components", "useFormAction.ts"), join("lib", "toast.ts")]);
  });
});
