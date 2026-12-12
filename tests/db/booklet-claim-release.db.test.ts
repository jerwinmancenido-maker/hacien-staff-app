// Booklet serial claim release (finding 1645) against MySQL 8 (TEST_DATABASE_URL).
// A claim whose document was hard-deleted is an orphan: only an active Admin
// may release it, only when no live document and no active spoiled row holds
// the number, always with a reason, always audited.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { bookletGrid, releasedNumberStatusText } from "@/lib/billing/booklet";
import { releaseBookletSerialClaim } from "@/lib/services/booklet-claim-release";
import { ForbiddenError } from "@/lib/permissions";
import { getSettingsSnapshot } from "@/lib/settings";
import type { DocActor } from "@/lib/services/quotes";
import { makeCustomer, makeUser, tag } from "./fixtures";

describe.skipIf(!env.hasDb)("Booklet serial claim release (MySQL)", () => {
  let admin: DocActor;
  let staff: DocActor;
  let seq = 900_000;

  const nextSerial = () => ++seq;

  beforeAll(async () => {
    // Seed the initial SettingsVersion on a freshly reset DB (makeSalesOrder
    // reads the latest version); the booklet suite does the same via
    // ensureWideBooklet's getSettingsSnapshot() call.
    await getSettingsSnapshot();
    admin = await makeUser("costs");
    staff = await makeUser("staff");
    const [maxClaim, maxBilling, maxSpoiled] = await Promise.all([
      db.bookletSerialClaim.aggregate({ _max: { number: true } }),
      db.billing.aggregate({ _max: { invoiceNo: true } }),
      db.spoiledBookletNumber.aggregate({ _max: { number: true } }),
    ]);
    seq =
      Math.max(
        900_000,
        Number(maxClaim._max.number ?? 0),
        Number(maxBilling._max.invoiceNo ?? 0),
        Number(maxSpoiled._max.number ?? 0),
      ) + Math.floor(Math.random() * 100);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function orphanClaim(type: "SI" | "DR" | "CR", number: number) {
    await db.bookletSerialClaim.create({ data: { type, number } });
  }

  const claimRow = (type: "SI" | "DR" | "CR", number: number) =>
    db.bookletSerialClaim.findUnique({ where: { type_number: { type, number } } });

  const auditRows = (type: "SI" | "DR" | "CR", number: number) =>
    db.auditLog.findMany({ where: { entityType: "BookletSerialClaim", entityId: `${type}-${number}` } });

  async function makeSalesOrder(customerId: string) {
    const latest = await db.settingsVersion.findFirstOrThrow({ orderBy: { version: "desc" } });
    return db.salesOrder.create({
      data: {
        number: `SO-T-${tag()}`,
        customerId,
        date: new Date("2026-06-01T00:00:00.000Z"),
        settingsVersionId: latest.id,
        withholding: {},
        createdById: admin.id,
        updatedById: admin.id,
      },
    });
  }

  async function makeBilling(invoiceNo: number, status: "OPEN" | "VOID") {
    const customer = await makeCustomer();
    const so = await makeSalesOrder(customer.id);
    return db.billing.create({
      data: {
        number: `SI-T-${tag()}`,
        salesOrderId: so.id,
        customerId: customer.id,
        invoiceNo,
        invoiceDate: new Date("2026-06-01T00:00:00.000Z"),
        dueDate: new Date("2026-06-01T00:00:00.000Z"),
        amount: "100.00",
        netExpected: "100.00",
        status,
        createdById: admin.id,
        updatedById: admin.id,
      },
    });
  }

  it("1. clean orphan claim releases; serial can be claimed again; one audit row with the reason", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await releaseBookletSerialClaim({ type: "SI", number: n, reason: "Billing hard-deleted in error cleanup" }, admin);
    expect(await claimRow("SI", n)).toBeNull();
    // The serial is free again.
    await db.bookletSerialClaim.create({ data: { type: "SI", number: n } });
    expect(await claimRow("SI", n)).not.toBeNull();
    const rows = await auditRows("SI", n);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe("delete");
    expect(rows[0]!.userId).toBe(admin.id);
    expect(rows[0]!.after).toMatchObject({ type: "SI", number: n, reason: "Billing hard-deleted in error cleanup" });
    // Cleanup: a direct db delete is blocked by the no-delete gate by design,
    // so release the re-created claim through the service instead.
    await releaseBookletSerialClaim({ type: "SI", number: n, reason: "test cleanup" }, admin);
    expect(await claimRow("SI", n)).toBeNull();
  });

  it("2. a live (OPEN) billing holding the SI number refuses; claim intact; no audit", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await makeBilling(n, "OPEN");
    await expect(
      releaseBookletSerialClaim({ type: "SI", number: n, reason: "should not happen" }, admin),
    ).rejects.toThrow(/billing/i);
    expect(await claimRow("SI", n)).not.toBeNull();
    expect(await auditRows("SI", n)).toHaveLength(0);
  });

  it("3. a VOID billing holding the SI number still refuses (void keeps the claim)", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await makeBilling(n, "VOID");
    await expect(
      releaseBookletSerialClaim({ type: "SI", number: n, reason: "should not happen" }, admin),
    ).rejects.toThrow(/billing/i);
    expect(await claimRow("SI", n)).not.toBeNull();
    expect(await auditRows("SI", n)).toHaveLength(0);
  });

  it("4. an active spoiled row holding the number refuses", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await db.spoiledBookletNumber.create({
      data: { type: "SI", number: n, reason: "Torn sheet", createdById: admin.id },
    });
    await expect(
      releaseBookletSerialClaim({ type: "SI", number: n, reason: "should not happen" }, admin),
    ).rejects.toThrow(/spoiled/i);
    expect(await claimRow("SI", n)).not.toBeNull();
    expect(await auditRows("SI", n)).toHaveLength(0);
  });

  it("5. a voided spoiled row does not block release", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await db.spoiledBookletNumber.create({
      data: {
        type: "SI",
        number: n,
        reason: "Torn sheet",
        createdById: admin.id,
        voidedAt: new Date("2026-06-02T00:00:00.000Z"),
        voidReason: "Marked spoiled by mistake",
      },
    });
    await releaseBookletSerialClaim({ type: "SI", number: n, reason: "Spoiled row was voided" }, admin);
    expect(await claimRow("SI", n)).toBeNull();
    expect(await auditRows("SI", n)).toHaveLength(1);
  });

  it("6. non-admin and inactive admin are refused with ForbiddenError; claim intact", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await expect(
      releaseBookletSerialClaim({ type: "SI", number: n, reason: "staff attempt" }, staff),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const inactiveAdmin = await db.user.create({
      data: {
        email: `inactive-admin-${tag()}@test.example.com`,
        name: "Inactive Admin",
        isAdmin: true,
        isApprover: true,
        active: false,
      },
    });
    await expect(
      releaseBookletSerialClaim(
        { type: "SI", number: n, reason: "inactive attempt" },
        inactiveAdmin as unknown as DocActor,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await claimRow("SI", n)).not.toBeNull();
    expect(await auditRows("SI", n)).toHaveLength(0);
  });

  it("7. blank or whitespace reason refuses before any write", async () => {
    const n = nextSerial();
    await orphanClaim("SI", n);
    await expect(
      releaseBookletSerialClaim({ type: "SI", number: n, reason: "   " }, admin),
    ).rejects.toThrow(/reason is required/i);
    expect(await claimRow("SI", n)).not.toBeNull();
    expect(await auditRows("SI", n)).toHaveLength(0);
  });

  it("8. releasing a serial with no claim is a clean refusal", async () => {
    const n = nextSerial();
    await expect(
      releaseBookletSerialClaim({ type: "SI", number: n, reason: "nothing to release" }, admin),
    ).rejects.toThrow(/no claim to release/i);
    expect(await auditRows("SI", n)).toHaveLength(0);
  });

  it("9a. DR orphan releases; DR held by a delivery refuses", async () => {
    const orphan = nextSerial();
    await orphanClaim("DR", orphan);
    await releaseBookletSerialClaim({ type: "DR", number: orphan, reason: "Delivery hard-deleted" }, admin);
    expect(await claimRow("DR", orphan)).toBeNull();

    const held = nextSerial();
    await orphanClaim("DR", held);
    const customer = await makeCustomer();
    const so = await makeSalesOrder(customer.id);
    await db.delivery.create({
      data: {
        salesOrderId: so.id,
        drNumber: String(held),
        deliveryDate: new Date("2026-06-01T00:00:00.000Z"),
        createdById: admin.id,
      },
    });
    await expect(
      releaseBookletSerialClaim({ type: "DR", number: held, reason: "should not happen" }, admin),
    ).rejects.toThrow(/delivery/i);
    expect(await claimRow("DR", held)).not.toBeNull();
    expect(await auditRows("DR", held)).toHaveLength(0);
  });

  it("9b. CR orphan releases; CR held by a collection refuses", async () => {
    const orphan = nextSerial();
    await orphanClaim("CR", orphan);
    await releaseBookletSerialClaim({ type: "CR", number: orphan, reason: "Collection hard-deleted" }, admin);
    expect(await claimRow("CR", orphan)).toBeNull();

    const held = nextSerial();
    await orphanClaim("CR", held);
    const customer = await makeCustomer();
    await db.collection.create({
      data: {
        number: `CR-T-${tag()}`,
        customerId: customer.id,
        date: new Date("2026-06-01T00:00:00.000Z"),
        method: "CASH",
        receiptNo: String(held),
        amountReceived: "100.00",
        createdById: admin.id,
      },
    });
    await expect(
      releaseBookletSerialClaim({ type: "CR", number: held, reason: "should not happen" }, admin),
    ).rejects.toThrow(/collection/i);
    expect(await claimRow("CR", held)).not.toBeNull();
    expect(await auditRows("CR", held)).toHaveLength(0);
  });

  it("11. PR-H classification agrees with bookletGrid: free for a clean release, spoiled for the voided-spoiled fixture", async () => {
    // The grid status for a number, built from the same sets
    // getBookletView feeds bookletGrid (live documents + surviving
    // claims as used; spoiled rows UNFILTERED by voidedAt), evaluated
    // at a one-number range so the grid's actual status for the
    // number is read directly. The fixture numbers live far outside
    // the configured booklet range — the out-of-range case: no slot
    // exists on the real page, yet the classification must still
    // follow the spoiled row.
    async function gridStatusFor(n: number) {
      const [billings, claims, spoiledRows] = await Promise.all([
        db.billing.findMany({
          where: { invoiceNo: n },
          select: { id: true, number: true, invoiceNo: true, status: true },
        }),
        db.bookletSerialClaim.findMany({ where: { type: "SI", number: n }, select: { number: true } }),
        db.spoiledBookletNumber.findMany({
          where: { type: "SI", number: n },
          select: { id: true, number: true, reason: true },
        }),
      ]);
      const covered = new Set<number>([
        ...billings.map((b) => b.invoiceNo),
        ...spoiledRows.map((r) => r.number),
      ]);
      const used = [
        ...billings,
        ...claims
          .filter((c) => !covered.has(c.number))
          .map((c) => ({ invoiceNo: c.number, status: "RECORDED" })),
      ];
      const grid = bookletGrid({ seriesFrom: n, seriesTo: n }, used, spoiledRows, "Sales Invoice");
      return grid.slots.find((slot) => slot.invoiceNo === n)!.status;
    }

    // Ordinary released case (test-1 shape): claimable, grid free.
    const clean = nextSerial();
    await orphanClaim("SI", clean);
    const cleanRes = await releaseBookletSerialClaim(
      { type: "SI", number: clean, reason: "Billing hard-deleted in error cleanup" },
      admin,
    );
    expect(cleanRes.claimable).toBe(true);
    const cleanGrid = await gridStatusFor(clean);
    expect(cleanGrid).toBe("free");
    expect(cleanGrid === "free").toBe(cleanRes.claimable);
    expect(releasedNumberStatusText(cleanRes.claimable ? "claimable" : "voided-spoiled")).toBe(
      "Released. The number is free to be claimed again.",
    );

    // Voided-spoiled case (test-5 shape): the release succeeds (the
    // guard reads active spoiled rows only), but the number is NOT
    // claimable — its voided spoiled row still holds it, the grid
    // shows spoiled, and the message must say so.
    const held = nextSerial();
    await orphanClaim("SI", held);
    await db.spoiledBookletNumber.create({
      data: {
        type: "SI",
        number: held,
        reason: "Torn sheet",
        createdById: admin.id,
        voidedAt: new Date("2026-06-02T00:00:00.000Z"),
        voidReason: "Marked spoiled by mistake",
      },
    });
    const heldRes = await releaseBookletSerialClaim(
      { type: "SI", number: held, reason: "Spoiled row was voided" },
      admin,
    );
    expect(await claimRow("SI", held)).toBeNull();
    expect(heldRes.claimable).toBe(false);
    const heldGrid = await gridStatusFor(held);
    expect(heldGrid).toBe("spoiled");
    expect(heldGrid === "free").toBe(heldRes.claimable);
    expect(releasedNumberStatusText(heldRes.claimable ? "claimable" : "voided-spoiled")).toBe(
      "Released. The number stays marked voided/spoiled and cannot be claimed again.",
    );
  });

  it("10. concurrency: two simultaneous releases — exactly one wins, one clean refusal, one audit row", async () => {
    for (let round = 0; round < 5; round++) {
      const n = nextSerial();
      await orphanClaim("SI", n);
      const results = await Promise.allSettled([
        releaseBookletSerialClaim({ type: "SI", number: n, reason: `race round ${round} A` }, admin),
        releaseBookletSerialClaim({ type: "SI", number: n, reason: `race round ${round} B` }, admin),
      ]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const bad = results.filter((r) => r.status === "rejected");
      expect(ok).toHaveLength(1);
      expect(bad).toHaveLength(1);
      expect((bad[0] as PromiseRejectedResult).reason.message).toMatch(/no claim to release/i);
      expect(await claimRow("SI", n)).toBeNull();
      expect(await auditRows("SI", n)).toHaveLength(1);
    }
  });
});
