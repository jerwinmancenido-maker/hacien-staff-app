import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import {
  firstName,
  orderTextBody,
  orderTextEventKey,
  ORDER_TEXT_CLAIM_TTL_MS,
  sendOrderText,
  type OrderTextDedupStore,
  type OrderTextSettings,
} from "@/lib/messaging/order-texts";

const ON: OrderTextSettings = {
  orderTextsEnabled: true,
  orderConfirmed: true,
  orderDelivered: true,
  orderPayment: true,
};
const OFF: OrderTextSettings = {
  orderTextsEnabled: false,
  orderConfirmed: false,
  orderDelivered: false,
  orderPayment: false,
};

function memDedup(): OrderTextDedupStore & { rows: Map<string, { state: string; claimedAt: number }> } {
  const rows = new Map<string, { state: string; claimedAt: number }>();
  return {
    rows,
    // Atomic claim, mirroring the DB store: the check-and-set happens
    // synchronously, with no await in between, so two concurrent claims
    // for the same eventKey can never both win. A claim is won when no
    // row exists, the row was released, or its claim has expired.
    claim(input: { eventKey: string }) {
      const row = rows.get(input.eventKey);
      if (!row) {
        const stamp = Date.now();
        rows.set(input.eventKey, { state: "claimed", claimedAt: stamp });
        return Promise.resolve(new Date(stamp));
      }
      if (row.state === "released" || (row.state === "claimed" && Date.now() - row.claimedAt > ORDER_TEXT_CLAIM_TTL_MS)) {
        row.state = "claimed";
        row.claimedAt = Date.now();
        return Promise.resolve(new Date(row.claimedAt));
      }
      return Promise.resolve(null);
    },
    async confirm(eventKey: string, claimedAt: Date) {
      const row = rows.get(eventKey);
      if (row?.state === "claimed" && row.claimedAt === claimedAt.getTime()) row.state = "sent";
    },
    async release(eventKey: string, claimedAt: Date) {
      const row = rows.get(eventKey);
      if (row?.state === "claimed" && row.claimedAt === claimedAt.getTime()) row.state = "released";
    },
  };
}

const recipient = {
  customerName: "Juan Dela Cruz",
  orderTextUpdates: true,
  contactName: "Juan Dela Cruz",
  contactPhone: "09171234567",
};

describe("order text templates (Q16, S-95)", () => {
  it("uses the owner-approved wording, first name + SO number only", () => {
    expect(orderTextBody("confirmed", "Juan", "SO-2026-0001")).toBe(
      "Hi Juan, your order SO-2026-0001 is confirmed. Thank you!",
    );
    expect(orderTextBody("delivered", "Juan", "SO-2026-0001")).toBe(
      "Hi Juan, your order SO-2026-0001 has been delivered. Thank you!",
    );
    expect(orderTextBody("payment", "Juan", "SO-2026-0001")).toBe(
      "Hi Juan, we received payment for your order SO-2026-0001. Thank you!",
    );
    for (const kind of ["confirmed", "delivered", "payment"] as const) {
      const body = orderTextBody(kind, "Juan", "SO-2026-0001");
      expect(body).not.toMatch(/https?:|www\.|₱|2307|balance|amount/i);
    }
  });

  it("takes the first name token, or 'there' when none is on file", () => {
    expect(firstName("Juan Dela Cruz")).toBe("Juan");
    expect(firstName("  Maria  ")).toBe("Maria");
    expect(firstName("")).toBe("there");
    expect(firstName(null)).toBe("there");
  });

  it("defaults all order texts OFF (Default chosen: until UniSMS keys, DPA and sender ID are confirmed)", () => {
    expect(DEFAULT_SETTINGS.messaging).toEqual(OFF);
  });

  it("builds a distinct event key per kind and source", () => {
    expect(orderTextEventKey("confirmed", "so-1")).toBe("confirmed:so-1");
    expect(orderTextEventKey("payment", "col-1")).toBe("payment:col-1");
    expect(orderTextEventKey("payment", "col-1")).not.toBe(orderTextEventKey("payment", "col-2"));
  });
});

describe("order text gating and duplicate prevention", () => {
  it("skips when the master switch, the template, or the customer switch is off — and never calls send", async () => {
    const calls: string[] = [];
    const send = async () => {
      calls.push("sent");
      return { ok: true as const, status: "sent" as const, logId: "log-1" };
    };
    const base = {
      kind: "confirmed" as const,
      salesOrderNumber: "SO-2026-0001",
      salesOrderId: "so-1",
      sourceId: "so-1",
      recipient,
    };
    expect(await sendOrderText(base, { settings: OFF, send, dedup: memDedup() })).toMatchObject({ status: "skipped" });
    expect(
      await sendOrderText(base, { settings: { ...ON, orderConfirmed: false }, send, dedup: memDedup() }),
    ).toMatchObject({ status: "skipped" });
    expect(
      await sendOrderText(
        { ...base, recipient: { ...recipient, orderTextUpdates: false } },
        { settings: ON, send, dedup: memDedup() },
      ),
    ).toMatchObject({ status: "skipped" });
    expect(
      await sendOrderText(
        { ...base, recipient: { ...recipient, contactPhone: "02-1234" } },
        { settings: ON, send, dedup: memDedup() },
      ),
    ).toMatchObject({ status: "skipped" });
    expect(calls).toEqual([]);
  });

  it("sends once, then skips the same event — but a different collection still sends", async () => {
    const dedup = memDedup();
    let calls = 0;
    const send = async () => {
      calls += 1;
      return { ok: true as const, status: "sent" as const, logId: `log-${calls}` };
    };
    const payment = (sourceId: string) => ({
      kind: "payment" as const,
      salesOrderNumber: "SO-2026-0001",
      salesOrderId: "so-1",
      sourceId,
      recipient,
    });
    expect(await sendOrderText(payment("col-1"), { settings: ON, send, dedup })).toMatchObject({ status: "sent" });
    expect(await sendOrderText(payment("col-1"), { settings: ON, send, dedup })).toMatchObject({ status: "skipped" });
    expect(await sendOrderText(payment("col-2"), { settings: ON, send, dedup })).toMatchObject({ status: "sent" });
    expect(calls).toBe(2);
    expect(dedup.rows.get("payment:col-1")?.state).toBe("sent");
    expect(dedup.rows.get("payment:col-2")?.state).toBe("sent");
  });

  it("does not mark a failed / not-sent attempt as sent, so an Admin retry stays possible", async () => {
    const dedup = memDedup();
    const send = async () => ({ ok: false as const, status: "failed" as const, error: "Provider down.", logId: "log-1" });
    const input = {
      kind: "confirmed" as const,
      salesOrderNumber: "SO-2026-0001",
      salesOrderId: "so-1",
      sourceId: "so-1",
      recipient,
    };
    expect(await sendOrderText(input, { settings: ON, send, dedup })).toMatchObject({ status: "failed" });
    // The claim taken before the send was released again on failure.
    expect(dedup.rows.get("confirmed:so-1")?.state).toBe("released");
  });
});

describe("order text claim-first dedup (finding 1651)", () => {
  const confirmedInput = {
    kind: "confirmed" as const,
    salesOrderNumber: "SO-2026-0001",
    salesOrderId: "so-1",
    sourceId: "so-1",
    recipient,
  };

  it("N concurrent triggers for the same event produce exactly one send", async () => {
    const dedup = memDedup();
    let sends = 0;
    // Recording stub with a provider delay: the window in which the old
    // check-then-act code let every concurrent trigger through.
    const send = async () => {
      sends += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true as const, status: "sent" as const, logId: `log-${sends}` };
    };
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => sendOrderText(confirmedInput, { settings: ON, send, dedup })),
    );
    expect(sends).toBe(1);
    expect(outcomes.filter((o) => o.status === "sent")).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === "skipped")).toHaveLength(7);
  });

  it("a failed send releases the claim, so a retry sends exactly once and later duplicates stay blocked", async () => {
    const dedup = memDedup();
    let attempts = 0;
    const flakySend = async () => {
      attempts += 1;
      if (attempts === 1) {
        return { ok: false as const, status: "failed" as const, error: "Provider down.", logId: "log-fail" };
      }
      return { ok: true as const, status: "sent" as const, logId: `log-${attempts}` };
    };
    expect(await sendOrderText(confirmedInput, { settings: ON, send: flakySend, dedup })).toMatchObject({
      status: "failed",
    });
    // Claim was released: a retry may claim the event again.
    expect(dedup.rows.get("confirmed:so-1")?.state).toBe("released");
    expect(await sendOrderText(confirmedInput, { settings: ON, send: flakySend, dedup })).toMatchObject({
      status: "sent",
    });
    expect(await sendOrderText(confirmedInput, { settings: ON, send: flakySend, dedup })).toMatchObject({
      status: "skipped",
    });
    expect(attempts).toBe(2);
  });

  it("an expired claim (owner died mid-send) can be taken over, a live claim cannot", async () => {
    const dedup = memDedup();
    const claimInput = { eventKey: "confirmed:so-1", kind: "confirmed" as const, salesOrderId: "so-1", sourceId: "so-1" };
    expect(await dedup.claim(claimInput)).not.toBeNull();
    expect(await dedup.claim(claimInput)).toBeNull();
    // Age the claim past the TTL, as a crashed process would leave it.
    const row = dedup.rows.get("confirmed:so-1");
    if (row) row.claimedAt = Date.now() - ORDER_TEXT_CLAIM_TTL_MS - 1;
    expect(await dedup.claim(claimInput)).not.toBeNull();
    expect(await dedup.claim(claimInput)).toBeNull();
  });

  it("a stale owner's confirm/release cannot touch the new owner's claim (fix round)", async () => {
    const dedup = memDedup();
    const claimInput = { eventKey: "confirmed:so-1", kind: "confirmed" as const, salesOrderId: "so-1", sourceId: "so-1" };
    // Seed A's claim directly with an old stamp, exactly as a claim whose
    // provider call hung past the TTL would look.
    const stampA = new Date(Date.now() - ORDER_TEXT_CLAIM_TTL_MS - 1000);
    dedup.rows.set("confirmed:so-1", { state: "claimed", claimedAt: stampA.getTime() });
    // B takes over.
    const stampB = await dedup.claim(claimInput);
    expect(stampB).toBeInstanceOf(Date);
    // A's stale release and stale confirm both fire: neither may touch
    // B's live claim.
    await dedup.release(claimInput.eventKey, stampA);
    expect(dedup.rows.get("confirmed:so-1")?.state).toBe("claimed");
    await dedup.confirm(claimInput.eventKey, stampA);
    expect(dedup.rows.get("confirmed:so-1")?.state).toBe("claimed");
    // B's own confirm still works.
    await dedup.confirm(claimInput.eventKey, stampB as Date);
    expect(dedup.rows.get("confirmed:so-1")?.state).toBe("sent");
  });

  it("a throwing send also releases the claim", async () => {
    const dedup = memDedup();
    const throwingSend = async (): Promise<never> => {
      throw new Error("Provider exploded.");
    };
    expect(await sendOrderText(confirmedInput, { settings: ON, send: throwingSend, dedup })).toMatchObject({
      status: "failed",
    });
    expect(dedup.rows.get("confirmed:so-1")?.state).toBe("released");
    let sends = 0;
    const okSend = async () => {
      sends += 1;
      return { ok: true as const, status: "sent" as const, logId: "log-ok" };
    };
    expect(await sendOrderText(confirmedInput, { settings: ON, send: okSend, dedup })).toMatchObject({
      status: "sent",
    });
    expect(sends).toBe(1);
  });
});

describe("a failed text never rolls back the order, delivery or payment", () => {
  it("sendOrderText never throws, even when the provider and the dedup store both throw", async () => {
    const throwingSend = async (): Promise<never> => {
      throw new Error("Provider exploded.");
    };
    const throwingDedup: OrderTextDedupStore = {
      async claim() {
        throw new Error("DB exploded.");
      },
      async confirm() {
        throw new Error("DB exploded.");
      },
      async release() {
        throw new Error("DB exploded.");
      },
    };
    const input = {
      kind: "delivered" as const,
      salesOrderNumber: "SO-2026-0001",
      salesOrderId: "so-1",
      sourceId: "del-1",
      recipient,
    };
    // No throw here is the point: callers run this AFTER their transaction
    // commits, and a text failure must not undo that committed record.
    const outcome = await sendOrderText(input, { settings: ON, send: throwingSend, dedup: throwingDedup });
    expect(outcome.status).toBe("failed");
    // And a throwing send alone is also contained, not propagated.
    const outcome2 = await sendOrderText(input, {
      settings: ON,
      send: throwingSend,
      dedup: memDedup(),
    });
    expect(outcome2.status).toBe("failed");
  });
});
