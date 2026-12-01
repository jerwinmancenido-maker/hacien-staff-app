import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SOUND_TONES,
  playSound,
  readSoundEnabled,
  soundStorageKey,
  writeSoundEnabled,
} from "@/lib/sound";

const root = process.cwd();
const src = (p: string) => readFileSync(join(root, p), "utf8");

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

class FakeParam {
  events: { method: "set" | "ramp"; value: number; time: number }[] = [];
  setValueAtTime(value: number, time: number) {
    this.events.push({ method: "set", value, time });
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.events.push({ method: "ramp", value, time });
  }
}
class FakeOscillator {
  type: OscillatorType = "sine";
  frequency = new FakeParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  connect(dest: unknown) {
    return dest;
  }
  start(t: number) {
    this.startedAt = t;
  }
  stop(t: number) {
    this.stoppedAt = t;
  }
}
class FakeGain {
  gain = new FakeParam();
  connect(dest: unknown) {
    return dest;
  }
}
class FakeAudioContext {
  currentTime = 0;
  state = "running";
  destination = {};
  oscillators: FakeOscillator[] = [];
  gains: FakeGain[] = [];
  createOscillator() {
    const o = new FakeOscillator();
    this.oscillators.push(o);
    return o;
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  resume() {
    return Promise.resolve();
  }
}

describe("sound kit specs (locked R3 parameters)", () => {
  it("A won chime: sine E5 then A5, ~320ms total, gain 0.25", () => {
    const won = SOUND_TONES.won;
    expect(won).toHaveLength(2);
    expect(won[0]).toMatchObject({ type: "sine", fromHz: 659.25, gain: 0.25 });
    expect(won[1]).toMatchObject({ type: "sine", fromHz: 880, gain: 0.25 });
    const totalMs = Math.max(...won.map((t) => t.startAtSec * 1000 + t.durMs));
    expect(totalMs).toBe(320);
  });

  it("B save pop: triangle 620 → 310 Hz, 90ms, gain 0.25", () => {
    expect(SOUND_TONES.save).toEqual([
      { type: "triangle", fromHz: 620, toHz: 310, startAtSec: 0, durMs: 90, gain: 0.25 },
    ]);
  });

  it("C soft alert: sine E4 → C4, 220ms, gain 0.20", () => {
    expect(SOUND_TONES.alert).toEqual([
      { type: "sine", fromHz: 329.63, toHz: 261.63, startAtSec: 0, durMs: 220, gain: 0.2 },
    ]);
  });
});

describe("sound preference (per user, OFF by default, guarded storage)", () => {
  it("keys the stored choice by user id", () => {
    expect(soundStorageKey("user-a")).not.toBe(soundStorageKey("user-b"));
    expect(soundStorageKey("user-a")).toContain("user-a");
  });

  it("defaults OFF: no storage, nothing stored, or anything but 'on'", () => {
    expect(readSoundEnabled(null, "user-a")).toBe(false);
    expect(readSoundEnabled(fakeStorage(), "user-a")).toBe(false);
    expect(readSoundEnabled(fakeStorage({ [soundStorageKey("user-a")]: "off" }), "user-a")).toBe(false);
    expect(readSoundEnabled(fakeStorage({ [soundStorageKey("user-a")]: "yes" }), "user-a")).toBe(false);
  });

  it("round-trips one user's choice without touching another's", () => {
    const storage = fakeStorage();
    writeSoundEnabled(storage, "user-a", true);
    expect(readSoundEnabled(storage, "user-a")).toBe(true);
    expect(readSoundEnabled(storage, "user-b")).toBe(false);
    writeSoundEnabled(storage, "user-a", false);
    expect(readSoundEnabled(storage, "user-a")).toBe(false);
  });

  it("a blocked storage read means OFF and a blocked write never throws", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readSoundEnabled(throwing, "user-a")).toBe(false);
    expect(() => writeSoundEnabled(throwing, "user-a", true)).not.toThrow();
    expect(() => writeSoundEnabled(null, "user-a", true)).not.toThrow();
  });
});

describe("playSound gate and construction", () => {
  it("plays nothing while the switch is off", () => {
    const ctx = new FakeAudioContext();
    const played = playSound("won", { enabled: false, context: ctx as unknown as AudioContext });
    expect(played).toBe(false);
    expect(ctx.oscillators).toHaveLength(0);
  });

  it("plays nothing when no audio context is available", () => {
    expect(playSound("save", { enabled: true, context: null })).toBe(false);
  });

  it("constructs the save pop on the context exactly per spec", () => {
    const ctx = new FakeAudioContext();
    const played = playSound("save", { enabled: true, context: ctx as unknown as AudioContext });
    expect(played).toBe(true);
    expect(ctx.oscillators).toHaveLength(1);
    const osc = ctx.oscillators[0]!;
    expect(osc.type).toBe("triangle");
    expect(osc.frequency.events).toEqual([
      { method: "set", value: 620, time: 0 },
      { method: "ramp", value: 310, time: 0.09 },
    ]);
    expect(ctx.gains[0]!.gain.events).toContainEqual({ method: "ramp", value: 0.25, time: 0.015 });
    expect(osc.startedAt).toBe(0);
    expect(osc.stoppedAt).toBeCloseTo(0.14);
  });

  it("constructs the won chime as two sequential sine notes", () => {
    const ctx = new FakeAudioContext();
    expect(playSound("won", { enabled: true, context: ctx as unknown as AudioContext })).toBe(true);
    expect(ctx.oscillators.map((o) => o.type)).toEqual(["sine", "sine"]);
    expect(ctx.oscillators.map((o) => o.frequency.events[0]!.value)).toEqual([659.25, 880]);
    expect(ctx.oscillators.map((o) => o.startedAt)).toEqual([0, 0.16]);
    expect(ctx.gains.map((g) => g.gain.events[1]!.value)).toEqual([0.25, 0.25]);
  });

  it("constructs the soft alert per spec", () => {
    const ctx = new FakeAudioContext();
    expect(playSound("alert", { enabled: true, context: ctx as unknown as AudioContext })).toBe(true);
    const osc = ctx.oscillators[0]!;
    expect(osc.type).toBe("sine");
    expect(osc.frequency.events).toEqual([
      { method: "set", value: 329.63, time: 0 },
      { method: "ramp", value: 261.63, time: 0.22 },
    ]);
    expect(ctx.gains[0]!.gain.events).toContainEqual({ method: "ramp", value: 0.2, time: 0.015 });
  });
});

describe("sound kit wiring", () => {
  it("the Phase 1b listening page is removed", () => {
    expect(existsSync(join(root, "src/app/(app)/sound-preview/page.tsx"))).toBe(false);
    expect(existsSync(join(root, "src/app/(app)/sound-preview/SoundPreview.tsx"))).toBe(false);
  });

  it("the layout puts the per-user sound switch in the top bar", () => {
    const layout = src("src/app/(app)/layout.tsx");
    expect(layout).toContain("<SoundSwitch userId={user.id} />");
  });

  it("the switch is a pressed-state top-bar icon button, defaulting off", () => {
    const sw = src("src/components/SoundSwitch.tsx");
    expect(sw).toContain('className="topbar-icon-btn"');
    expect(sw).toContain("aria-pressed={on}");
    expect(sw).toContain("writeSoundEnabled");
    // Storage goes through the guarded lib helpers, never raw setItem.
    expect(sw).not.toContain(".setItem(");
  });

  it("sound A is wired at the Phase 1b won tick", () => {
    expect(src("src/components/WonTick.tsx")).toContain("playWonChime()");
  });

  it("sound B is wired at the established save-feedback point in useFormAction", () => {
    const form = src("src/components/useFormAction.ts");
    const toastAt = form.indexOf("opts.savedMessage, kind: \"ok\"");
    const popAt = form.indexOf("playSavePop()");
    expect(toastAt).toBeGreaterThan(-1);
    expect(popAt).toBeGreaterThan(toastAt);
  });

  it("sound C rides every error toast through the toast bus, alongside the visible error", () => {
    const toast = src("src/lib/toast.ts");
    expect(toast).toContain('if (req.kind === "error") playSoftAlert();');
    expect(toast).toContain("window.dispatchEvent");
  });
});

describe("sound preference session fallback (fix round F5)", () => {
  const throwing = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };

  it("a blocked write keeps the choice in memory for the session — reads check it first", () => {
    writeSoundEnabled(throwing, "user-blocked", true);
    expect(readSoundEnabled(throwing, "user-blocked")).toBe(true);
    // Even with no storage object at all, the session value answers.
    expect(readSoundEnabled(null, "user-blocked")).toBe(true);
    writeSoundEnabled(throwing, "user-blocked", false);
    expect(readSoundEnabled(throwing, "user-blocked")).toBe(false);
  });

  it("a later successful write clears the fallback — persisted truth wins again", () => {
    writeSoundEnabled(throwing, "user-blocked", true);
    expect(readSoundEnabled(throwing, "user-blocked")).toBe(true);
    const ok = fakeStorage();
    writeSoundEnabled(ok, "user-blocked", false);
    expect(readSoundEnabled(ok, "user-blocked")).toBe(false);
    // The fallback is gone: a blocked read is OFF again, not the stale
    // session value.
    expect(readSoundEnabled(throwing, "user-blocked")).toBe(false);
  });
});
