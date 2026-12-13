// Pricelist plan S6 (build item B6) — the §5.3 failure safeguard,
// as a pure function: no successful sweep run logged by 06:30 PHT
// raises the alert; not completed by 08:00 PHT it escalates. The
// clock is the PHT wall clock (the sweep runs at 06:00 PHT daily,
// every calendar day), so every case is built in UTC and read in PHT
// (UTC+8). A successful run — scheduled OR a person's manual run,
// the runbook remedy — on the same PHT day clears the safeguard.

import { describe, expect, it } from "vitest";
import { evaluateSweepWatchdog, phtDayKey } from "@/lib/pricelist/sweep";

// 2027-01-10 in PHT. PHT = UTC+8, so 06:00 PHT = 22:00 UTC the day before.
const at = (phtHour: number, phtMinute: number, day = 10) =>
  new Date(Date.UTC(2027, 0, day, phtHour - 8, phtMinute));

describe("phtDayKey", () => {
  it("keys an instant by its PHT calendar day", () => {
    expect(phtDayKey(new Date("2027-01-09T16:00:00Z"))).toBe("2027-01-10"); // 00:00 PHT Jan 10
    expect(phtDayKey(new Date("2027-01-09T15:59:59Z"))).toBe("2027-01-09"); // 23:59 PHT Jan 9
    expect(phtDayKey(at(6, 0))).toBe("2027-01-10");
  });
});

describe("evaluateSweepWatchdog (§5.3 failure safeguard)", () => {
  it("is quiet before 06:30 even with no run at all", () => {
    expect(evaluateSweepWatchdog(at(6, 0), null).state).toBe("OK");
    expect(evaluateSweepWatchdog(at(6, 29), null).state).toBe("OK");
  });

  it("raises the alert at 06:30 when no successful run is logged", () => {
    expect(evaluateSweepWatchdog(at(6, 30), null).state).toBe("ALERT");
    expect(evaluateSweepWatchdog(at(7, 59), null).state).toBe("ALERT");
  });

  it("escalates at 08:00 when the day still has no successful run", () => {
    expect(evaluateSweepWatchdog(at(8, 0), null).state).toBe("ESCALATE");
    expect(evaluateSweepWatchdog(at(23, 45), null).state).toBe("ESCALATE");
  });

  it("a successful run today clears the safeguard at any later hour", () => {
    expect(evaluateSweepWatchdog(at(9, 0), "2027-01-10").state).toBe("OK");
    expect(evaluateSweepWatchdog(at(6, 45), "2027-01-10").state).toBe("OK");
  });

  it("yesterday's success does not count for today", () => {
    expect(evaluateSweepWatchdog(at(9, 0), "2027-01-09").state).toBe("ESCALATE");
    expect(evaluateSweepWatchdog(at(6, 45), "2027-01-09").state).toBe("ALERT");
  });

  it("a run still inside its window (before 06:30) is not an alert", () => {
    // The 06:00 run may still be working; the safeguard fires on the
    // absence of a LOGGED success by the deadline, not on the run's
    // absence at 06:00 sharp.
    expect(evaluateSweepWatchdog(at(6, 5), null).state).toBe("OK");
  });
});
