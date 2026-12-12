// PR-F — Store Orders empty-state connection status line, against
// MySQL 8 (TEST_DATABASE_URL). The state/scenario tests create
// StoreOrder rows directly with explicit createdAt/paidAt, per the
// plan (delta round 3, P3E-4): the production intake stamps createdAt
// itself and cannot produce the out-of-order scenario.
//
// Shared-suite discipline (the fixtures rule: one accumulating test
// database, nothing is ever deleted): the sentinel orders below use
// explicit FAR-FUTURE createdAt values (2199), so they are the global
// newest arrivals no matter what other suites planted before this
// file runs, and their assertions stay deterministic in a full gate.
// The never-arrived cells (1 and 3) cannot be staged against a
// globally empty table in that shared world, so they are pinned at
// the composition seam (lastArrivalAt: null) plus the invariant that
// the lookup is null exactly when the table is empty — in a scoped
// run of this file on a fresh database the empty branch executes for
// real, because this file plants its first order only in test 3.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { createStoreOrderFromApi } from "@/lib/store-orders/intake";
import {
  getLastStoreOrderArrivalAt,
  listStoreOrders,
  storeOrderEmptyStatusLine,
} from "@/lib/store-orders/views";
import { makeUser, tag } from "./fixtures";

const NEVER_ARRIVED = "Listening for website orders. No website order has arrived yet.";

// Sentinel instants (UTC; PHT is UTC+8). A: paid Monday, received
// Wednesday. B: paid and received Tuesday. The true last arrival is
// A's Wednesday createdAt — a paidAt-ordered read would answer
// Tuesday (B) instead.
const A_CREATED = new Date("2199-06-05T02:00:00.000Z"); // Wed 10:00 PHT
const A_PAID = new Date("2199-06-03T02:00:00.000Z"); // Mon
const B_CREATED = new Date("2199-06-04T02:00:00.000Z"); // Tue
const B_PAID = new Date("2199-06-04T02:00:00.000Z"); // Tue

async function seedOrder(overrides: {
  status: "PAID" | "REFUNDED";
  createdAt: Date;
  paidAt: Date;
}) {
  const t = tag();
  return db.storeOrder.create({
    data: {
      number: `WO-2199-${t}`,
      status: overrides.status,
      gatewayName: "TestPay",
      gatewayPaymentRef: `pay-${t}`,
      gatewayPaymentKey: `gw-arrival-${t}`,
      amountPaid: "100.00",
      gatewayFee: "0.00",
      deliveryFee: "0.00",
      buyerName: `Arrival Buyer ${t}`,
      buyerEmail: `arrival-${t}@example.com`,
      buyerPhone: "09171234567",
      addressStreet: "1 Arrival St",
      paidAt: overrides.paidAt,
      createdAt: overrides.createdAt,
    },
  });
}

function orderBody(t: string) {
  return {
    gateway: { name: "TestPay", paymentRef: `pay-${t}`, idempotencyKey: `gw-dup-${t}` },
    paidAt: "2026-11-27T02:00:00.000Z",
    amountPaid: "500.00",
    gatewayFee: "0.00",
    deliveryFee: "0.00",
    currency: "PHP",
    buyer: { name: `Dup Buyer ${t}`, email: `dup-${t}@example.com`, phone: "09171234567" },
    deliveryAddress: {
      label: "Home",
      street: "1 Test St",
      barangay: "Brgy Test",
      cityMunicipality: "Pasig",
      province: "Metro Manila",
      zip: "1600",
    },
    lines: [{ sku: null, title: "Test Widget", qty: "1", unit: "pc", unitPrice: "500.00", termEndDate: null }],
  };
}

describe("store-orders arrival status line (PR-F)", () => {
  it("the lookup is null exactly when no store order exists", async () => {
    if (!env.hasDb) return;
    const count = await db.storeOrder.count();
    const arrival = await getLastStoreOrderArrivalAt();
    if (count === 0) {
      expect(arrival).toBeNull();
    } else {
      expect(arrival).not.toBeNull();
    }
  });

  it("composes the line for all six state cells", () => {
    // Cell 1 — unfiltered empty, no store order has ever arrived.
    expect(storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: null })).toBe(NEVER_ARRIVED);
    // Cell 3 — status-filtered empty, no arrival ever: the filter is
    // not the reason nothing shows, so the text is cell 1's (the
    // filter never reaches the composition).
    expect(storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: null })).toBe(NEVER_ARRIVED);
    // Cell 2 — status-filtered empty, arrivals exist outside the
    // filter: listening + the global last arrival, labelled as such.
    expect(storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: A_CREATED })).toBe(
      `Listening for website orders. Last website order arrival: ${formatDateTime(A_CREATED)}.`,
    );
    // Cell 4 — out-of-range page empty: the plan gives it cell 2's
    // text (the global last arrival), never a page-local fact.
    expect(storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: A_CREATED })).toBe(
      `Listening for website orders. Last website order arrival: ${formatDateTime(A_CREATED)}.`,
    );
    // Cell 5 — renewals-due empty: NO status line, arrival or not.
    expect(storeOrderEmptyStatusLine({ renewalsOnly: true, lastArrivalAt: A_CREATED })).toBeNull();
    expect(storeOrderEmptyStatusLine({ renewalsOnly: true, lastArrivalAt: null })).toBeNull();
    // Cell 6 — status filter + renewals-due: renewals wins, NO line.
    expect(storeOrderEmptyStatusLine({ renewalsOnly: true, lastArrivalAt: A_CREATED })).toBeNull();
    // The arrival rendering is PHT (formatDateTime is Asia/Manila).
    expect(formatDateTime(A_CREATED)).toContain("Jun 5, 2199");
  });

  it("a duplicate gateway post does not move the last-arrival time", async () => {
    if (!env.hasDb) return;
    const actor = await makeUser("costs");
    const t = tag();
    const first = await createStoreOrderFromApi(orderBody(t), actor, { configured: false });
    expect(first.duplicate).toBe(false);
    const row = await db.storeOrder.findUniqueOrThrow({ where: { id: first.order.id } });
    // At this point in the file no sentinel exists yet, and every
    // other suite's orders carry real-now createdAt from earlier in
    // the run — this post is the global newest arrival.
    expect((await getLastStoreOrderArrivalAt())?.getTime()).toBe(row.createdAt.getTime());

    const second = await createStoreOrderFromApi(orderBody(t), actor, { configured: false });
    expect(second.duplicate).toBe(true);
    expect(second.order.id).toBe(first.order.id);
    const count = await db.storeOrder.count({ where: { gatewayPaymentKey: `gw-dup-${t}` } });
    expect(count).toBe(1);
    // The replay created nothing, so the last arrival is still the
    // FIRST post's createdAt.
    expect((await getLastStoreOrderArrivalAt())?.getTime()).toBe(row.createdAt.getTime());
  });

  it("cells 2/4 + out-of-order scenario: the line reads the global newest createdAt, never paidAt", async () => {
    if (!env.hasDb) return;
    const a = await seedOrder({ status: "REFUNDED", createdAt: A_CREATED, paidAt: A_PAID });
    await seedOrder({ status: "PAID", createdAt: B_CREATED, paidAt: B_PAID });

    // The lookup is unfiltered: A is REFUNDED, B is PAID, and the
    // answer spans both — Wednesday (A's createdAt), not Tuesday
    // (B's later paidAt) and not Monday (A's paidAt).
    const arrival = await getLastStoreOrderArrivalAt();
    expect(arrival?.getTime()).toBe(A_CREATED.getTime());
    expect(arrival?.getTime()).not.toBe(B_PAID.getTime());
    expect(arrival?.getTime()).not.toBe(A_PAID.getTime());

    const line = storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: arrival });
    expect(line).toBe(`Listening for website orders. Last website order arrival: ${formatDateTime(A_CREATED)}.`);
    expect(line).toContain("Jun 5, 2199");
    expect(line).not.toContain("Jun 4, 2199");
    expect(line).not.toContain("Jun 3, 2199");
    expect(a.id).toBeTruthy();

    // Cell 4 staged for real: an out-of-range page renders the empty
    // state (listStoreOrders does not clamp page) while arrivals
    // exist — and the line for that state is the same global line.
    const beyond = await listStoreOrders({ page: 9999 });
    expect(beyond.rows).toHaveLength(0);
    expect(beyond.total).toBeGreaterThan(0);
    expect(beyond.totalPages).toBeLessThan(9999);
    expect(storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: await getLastStoreOrderArrivalAt() })).toBe(line);
  });

  it("lead-only overlay: a newer lead never moves the arrival line", async () => {
    if (!env.hasDb) return;
    const t = tag();
    // A lead that arrived (far) later than every store order. Leads
    // are not a permitted source: the line must not move.
    await db.lead.create({
      data: {
        number: `LEAD-2199-${t}`.slice(0, 40),
        submissionType: "RFQ",
        name: `Lead Only ${t}`,
        email: `leadonly-${t}@example.com`,
        businessAddress: "1 Lead St",
        message: "Please quote.",
        sourceSurface: "WEBSITE",
        antiSpamState: "ASSERTED_UNVERIFIED",
        payloadJson: {},
        dedupeKey: `leadonly-${t}`,
        createdAt: new Date("2199-07-01T02:00:00.000Z"),
      },
    });
    const arrival = await getLastStoreOrderArrivalAt();
    expect(arrival?.getTime()).toBe(A_CREATED.getTime());
    const line = storeOrderEmptyStatusLine({ renewalsOnly: false, lastArrivalAt: arrival });
    expect(line).toContain("Jun 5, 2199");
    expect(line).not.toContain("Jul 1, 2199");
  });
});
