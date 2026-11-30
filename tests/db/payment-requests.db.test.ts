// Supplier payment requests (ERP adoption item 3) against MySQL 8
// (TEST_DATABASE_URL). Covers the whole lifecycle: create under the
// open-request cap, approve / reject gates, settle through the existing
// supplier-payment service, void-payment revert, void-bill cancel.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { ForbiddenError } from "@/lib/permissions";
import { DocRuleError } from "@/lib/documents/common";
import {
  approvePurchaseOrder,
  createStandalonePurchaseOrder,
  markPurchaseOrderSent,
} from "@/lib/services/purchase-orders";
import { recordSupplierBill, voidSupplierBill } from "@/lib/services/supplier-bills";
import {
  recordSupplierPayment,
  voidSupplierPayment,
  type PayablesActor,
} from "@/lib/services/supplier-payments";
import {
  approvePaymentRequest,
  createPaymentRequest,
  rejectPaymentRequest,
} from "@/lib/services/payment-requests";
import { freshYear, makeSupplier, makeUser, paymentProof, tag } from "./fixtures";

describe.skipIf(!env.hasDb)("supplier payment requests (MySQL)", () => {
  let admin: PayablesActor;
  let staff: PayablesActor;
  let viewer: PayablesActor;

  beforeAll(async () => {
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-payreq-uploads-"));
    [admin, viewer] = await Promise.all([makeUser("costs"), makeUser("viewer")]);
    // The requester is ordinary staff (edit_data, no approve) WITH the
    // costs flag — assertPoAccess refuses cost-blind actors, same as
    // recording a supplier bill does.
    const t = tag();
    staff = await db.user.create({
      data: { email: `requester-${t}@test.example.com`, name: `Requester ${t}`, isStaff: true, canSeeCosts: true },
    });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  async function openBill(year: number, amount: string) {
    const supplier = await makeSupplier();
    const po = await createStandalonePurchaseOrder(
      {
        supplierId: supplier.id,
        supplierContactId: null,
        date: new Date(Date.UTC(year, 2, 1)),
        expectedDate: null,
        terms: "Net 30",
        deliveryAddressText: null,
        supplierAddressText: null,
        notes: null,
        items: [{ id: null, description: "Goods", kind: "GOODS", qty: "1", unit: "lot", unitCost: amount }],
      },
      admin,
    );
    await approvePurchaseOrder(po.id, admin);
    await markPurchaseOrderSent(po.id, admin);
    const bill = await recordSupplierBill(
      po.id,
      { billNumber: `INV-${tag()}`, billDate: new Date(Date.UTC(year, 2, 5)), amount, notes: null, lines: [] },
      admin,
    );
    return { supplier, po, bill };
  }

  const due = (year: number) => new Date(Date.UTC(year, 2, 20));

  it("creates a full request; a second one over the cap is refused", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "10000.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "10000.00", dueDate: due(year), note: "Pay in full" },
      staff,
    );
    expect(req.status).toBe("PENDING");
    expect(req.requestedById).toBe(staff.id);
    await expect(
      createPaymentRequest({ supplierBillId: bill.id, amount: "0.01", dueDate: due(year) }, staff),
    ).rejects.toBeInstanceOf(DocRuleError);
    // Audit rows exist for the create.
    const audits = await db.auditLog.findMany({ where: { entityType: "SupplierPaymentRequest", entityId: req.id } });
    expect(audits.some((a) => a.action === "create")).toBe(true);
  });

  it("refuses amounts above the outstanding and non-positive amounts", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "5000.00");
    await expect(
      createPaymentRequest({ supplierBillId: bill.id, amount: "5000.01", dueDate: due(year) }, staff),
    ).rejects.toBeInstanceOf(DocRuleError);
    await expect(
      createPaymentRequest({ supplierBillId: bill.id, amount: "0.00", dueDate: due(year) }, staff),
    ).rejects.toBeInstanceOf(DocRuleError);
  });

  it("partial requests may coexist up to the outstanding, no further", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "9000.00");
    await createPaymentRequest({ supplierBillId: bill.id, amount: "4000.00", dueDate: due(year) }, staff);
    await createPaymentRequest({ supplierBillId: bill.id, amount: "5000.00", dueDate: due(year) }, staff);
    await expect(
      createPaymentRequest({ supplierBillId: bill.id, amount: "0.01", dueDate: due(year) }, staff),
    ).rejects.toBeInstanceOf(DocRuleError);
  });

  it("gates: viewer cannot create; staff cannot approve; approver can", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "3000.00");
    await expect(
      createPaymentRequest({ supplierBillId: bill.id, amount: "1000.00", dueDate: due(year) }, viewer),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "1000.00", dueDate: due(year) },
      staff,
    );
    await expect(approvePaymentRequest(req.id, staff)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(approvePaymentRequest(req.id, viewer)).rejects.toBeInstanceOf(ForbiddenError);
    const approved = await approvePaymentRequest(req.id, admin);
    expect(approved.status).toBe("APPROVED");
    expect(approved.decidedById).toBe(admin.id);
    // A decided request cannot be decided again.
    await expect(approvePaymentRequest(req.id, admin)).rejects.toBeInstanceOf(DocRuleError);
  });

  it("self-approval is refused for every role; another approver can approve; the requester may still reject their own", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "6000.00");
    // A second approver-capable user (Admin + Approver + costs), so the
    // requester genuinely holds the approve permission — the refusal must
    // come from the self-approval rule, not the permission gate.
    const requester = await makeUser("costs");
    const own = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "2500.00", dueDate: due(year), note: "Own request" },
      requester,
    );
    expect(own.requestedById).toBe(requester.id);
    const err = await approvePaymentRequest(own.id, requester).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DocRuleError);
    expect((err as Error).message).toBe("You requested this payment, so someone else must approve it.");
    // The refused approval changed nothing.
    const still = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: own.id } });
    expect(still.status).toBe("PENDING");
    expect(still.decidedById).toBeNull();
    // A different approver approves the same request fine.
    const approved = await approvePaymentRequest(own.id, admin);
    expect(approved.status).toBe("APPROVED");
    expect(approved.decidedById).toBe(admin.id);
    // Reject path (stated call): NOT blocked for the requester — turning a
    // request down moves no money, so a requester may withdraw their own.
    const own2 = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "1000.00", dueDate: due(year), note: "Withdraw me" },
      requester,
    );
    const rejected = await rejectPaymentRequest(own2.id, "Raised by mistake", requester);
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.decidedById).toBe(requester.id);
  });

  it("reject needs a reason and frees the reserved amount", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "2000.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "2000.00", dueDate: due(year) },
      staff,
    );
    await expect(rejectPaymentRequest(req.id, "  ", admin)).rejects.toBeInstanceOf(DocRuleError);
    const rejected = await rejectPaymentRequest(req.id, "Wrong account details", admin);
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.decisionNote).toBe("Wrong account details");
    // The full amount can be requested again after the rejection.
    const again = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "2000.00", dueDate: due(year) },
      staff,
    );
    expect(again.status).toBe("PENDING");
  });

  it("paying an APPROVED request through the payment service marks it PAID and drops the bill balance exactly", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "10000.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "4000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(req.id, admin);
    const payment = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "4000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "4000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
        paymentRequestId: req.id,
      },
      admin,
      paymentProof,
    );
    const settled = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(settled.status).toBe("PAID");
    expect(settled.supplierPaymentId).toBe(payment.id);
    expect(settled.paidAt).not.toBeNull();
    const after = await db.supplierBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(after.status).toBe("PARTIALLY_PAID");
    const audits = await db.auditLog.findMany({ where: { entityType: "SupplierPaymentRequest", entityId: req.id } });
    expect(audits.map((a) => a.action)).toContain("update");
  });

  it("a payment that under-covers the request's bill is refused whole; a PENDING request cannot be settled", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "8000.00");
    const pending = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "3000.00", dueDate: due(year) },
      staff,
    );
    await expect(
      recordSupplierPayment(
        {
          supplierId: supplier.id,
          date: new Date(Date.UTC(year, 2, 12)),
          method: "BANK_TRANSFER",
        reference: "REF-TEST",
          cashAccountId: null,
          amountPaid: "3000.00",
          allocations: [{ supplierBillId: bill.id, cashApplied: "3000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
          paymentRequestId: pending.id,
        },
        admin,
        paymentProof,
      ),
    ).rejects.toBeInstanceOf(DocRuleError);

    const approved = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "5000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(approved.id, admin);
    await expect(
      recordSupplierPayment(
        {
          supplierId: supplier.id,
          date: new Date(Date.UTC(year, 2, 12)),
          method: "BANK_TRANSFER",
        reference: "REF-TEST",
          cashAccountId: null,
          amountPaid: "4999.99",
          allocations: [{ supplierBillId: bill.id, cashApplied: "4999.99", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
          paymentRequestId: approved.id,
        },
        admin,
        paymentProof,
      ),
    ).rejects.toBeInstanceOf(DocRuleError);
    // Nothing was recorded by the refused attempts.
    const payments = await db.supplierPayment.count({ where: { supplierId: supplier.id } });
    expect(payments).toBe(0);
    const still = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: approved.id } });
    expect(still.status).toBe("APPROVED");
  });

  it("voiding the settling payment returns the request to APPROVED", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "6000.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "6000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(req.id, admin);
    const payment = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "6000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "6000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
        paymentRequestId: req.id,
      },
      admin,
      paymentProof,
    );
    await voidSupplierPayment(payment.id, "Paid the wrong supplier", admin);
    const reverted = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(reverted.status).toBe("APPROVED");
    expect(reverted.supplierPaymentId).toBeNull();
    expect(reverted.paidAt).toBeNull();
  });

  it("voiding a bill cancels its open requests in the same step", async () => {
    const year = await freshYear();
    const { bill } = await openBill(year, "7000.00");
    const pending = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "3000.00", dueDate: due(year) },
      staff,
    );
    const approved = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "4000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(approved.id, admin);
    await voidSupplierBill(bill.id, "Duplicate bill", admin);
    const p = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: pending.id } });
    const a = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: approved.id } });
    expect(p.status).toBe("CANCELLED");
    expect(a.status).toBe("CANCELLED");
    expect(p.decisionNote).toContain("Duplicate bill");
    // No new requests on a void bill.
    await expect(
      createPaymentRequest({ supplierBillId: bill.id, amount: "1.00", dueDate: due(year) }, staff),
    ).rejects.toBeInstanceOf(DocRuleError);
  });

  it("an unlinked full payment cancels the bill's open request; voiding the payment restores it", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "10000.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "10000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(req.id, admin);
    // Recorded from the bill page — no request link.
    const payment = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "10000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "10000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    const stuck = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(stuck.status).toBe("CANCELLED");
    expect(stuck.decisionNote).toContain(payment.number);
    expect(stuck.decidedById).toBe(admin.id);
    expect(stuck.supplierPaymentId).toBe(payment.id);
    const audits = await db.auditLog.findMany({ where: { entityType: "SupplierPaymentRequest", entityId: req.id } });
    const cancelAudit = audits.find((a) => {
      const after = a.after as unknown as { cancelledByPaymentId?: string } | null;
      return after?.cancelledByPaymentId === payment.id;
    });
    expect(cancelAudit).toBeTruthy();

    await voidSupplierPayment(payment.id, "Bank rejected the transfer", admin);
    const restored = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(restored.status).toBe("APPROVED");
    expect(restored.supplierPaymentId).toBeNull();
    expect(restored.decisionNote).toBeNull();
    expect(restored.decidedById).toBeNull();
    expect(restored.decidedAt).toBeNull();
  });

  it("a partial unlinked payment cancels only the requests that no longer fit", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "10000.00");
    const big = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "8000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(big.id, admin);
    const small = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "2000.00", dueDate: due(year) },
      staff,
    );
    const payment = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "5000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "5000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    // 5,000.00 still owed: the 8,000.00 request no longer fits, the 2,000.00 does.
    const bigAfter = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: big.id } });
    expect(bigAfter.status).toBe("CANCELLED");
    expect(bigAfter.decisionNote).toContain(payment.number);
    const smallAfter = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: small.id } });
    expect(smallAfter.status).toBe("PENDING");
    expect(smallAfter.supplierPaymentId).toBeNull();
    // The cap counts only what is still open: 3,000.00 more can be requested.
    const more = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "3000.00", dueDate: due(year) },
      staff,
    );
    expect(more.status).toBe("PENDING");
  });

  it("a PENDING request cancelled by an unlinked payment returns to PENDING when the payment is voided", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "6000.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "6000.00", dueDate: due(year) },
      staff,
    );
    const payment = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "6000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "6000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    const stuck = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(stuck.status).toBe("CANCELLED");
    await voidSupplierPayment(payment.id, "Paid the wrong supplier", admin);
    const restored = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(restored.status).toBe("PENDING");
    expect(restored.supplierPaymentId).toBeNull();
  });
  it("a void does NOT restore a request that no longer fits the bill's remaining cap", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "13500.00");
    const req = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "10000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(req.id, admin);
    // An unlinked payment of 4,000.00 leaves 9,500.00 owed: the
    // 10,000.00 request no longer fits and is cancelled by it.
    const p1 = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "4000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "4000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    const stuck = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(stuck.status).toBe("CANCELLED");
    expect(stuck.supplierPaymentId).toBe(p1.id);
    // Meanwhile another unlinked payment leaves only 2,000.00 owed,
    // and a fresh request takes that last 2,000.00 of cap room.
    await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 13)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "7500.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "7500.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    const small = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "2000.00", dueDate: due(year) },
      staff,
    );
    expect(small.status).toBe("PENDING");
    // Voiding the first payment raises what is owed to 6,000.00 — but
    // 2,000.00 of that is already covered by the open request, leaving
    // 4,000.00 of room. The 10,000.00 request must stay cancelled:
    // restoring it would reopen an unpayable request over the cap.
    await voidSupplierPayment(p1.id, "Bank rejected the transfer", admin);
    const after = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: req.id } });
    expect(after.status).toBe("CANCELLED");
    expect(after.decisionNote).toContain(p1.number);
    expect(after.decisionNote).toContain("no longer fits");
    // The audit trail explains the blocked restore, with the figures.
    const audits = await db.auditLog.findMany({ where: { entityType: "SupplierPaymentRequest", entityId: req.id } });
    const blockedAudit = audits.find((a) => {
      const afterJson = a.after as unknown as { restoreBlocked?: boolean } | null;
      return afterJson?.restoreBlocked === true;
    });
    expect(blockedAudit).toBeTruthy();
    // Cap invariant, checked in SQL: open requests (2,000.00) never
    // exceed what is still owed (13,500.00 − 7,500.00 posted = 6,000.00).
    const rows = await db.$queryRaw<{ openTotal: string; paidTotal: string }[]>`
      SELECT
        (SELECT COALESCE(SUM(amount), 0) FROM SupplierPaymentRequest
          WHERE supplierBillId = ${bill.id} AND status IN ('PENDING', 'APPROVED')) AS openTotal,
        (SELECT COALESCE(SUM(a.cashApplied + a.withholdingApplied), 0) FROM SupplierPaymentAllocation a
          JOIN SupplierPayment p ON p.id = a.supplierPaymentId
          WHERE a.supplierBillId = ${bill.id} AND p.status = 'POSTED') AS paidTotal`;
    const totals = rows[0];
    if (!totals) throw new Error("cap invariant query returned no rows");
    expect(Number(totals.openTotal)).toBe(2000);
    expect(Number(totals.paidTotal)).toBe(7500);
    expect(13500 - Number(totals.paidTotal)).toBeGreaterThanOrEqual(Number(totals.openTotal));
    // The room that does exist is real: exactly 4,000.00 more fits.
    const more = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "4000.00", dueDate: due(year) },
      staff,
    );
    expect(more.status).toBe("PENDING");
  });

  it("one payment cancelling two requests: a void restores only the ones that still fit, oldest first", async () => {
    const year = await freshYear();
    const { supplier, bill } = await openBill(year, "10000.00");
    const big = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "8000.00", dueDate: due(year) },
      staff,
    );
    await approvePaymentRequest(big.id, admin);
    const small = await createPaymentRequest(
      { supplierBillId: bill.id, amount: "2000.00", dueDate: due(year) },
      staff,
    );
    // Pin the creation order: same-millisecond createdAt values must
    // not decide which request is restored first.
    await db.supplierPaymentRequest.update({ where: { id: big.id }, data: { createdAt: new Date(Date.UTC(year, 2, 6)) } });
    await db.supplierPaymentRequest.update({ where: { id: small.id }, data: { createdAt: new Date(Date.UTC(year, 2, 7)) } });
    // One unlinked payment of 9,000.00 leaves 1,000.00 owed: BOTH
    // requests are cancelled by it.
    const p1 = await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 12)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "9000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "9000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    for (const r of [big, small]) {
      const row = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: r.id } });
      expect(row.status).toBe("CANCELLED");
      expect(row.supplierPaymentId).toBe(p1.id);
    }
    // Another payment takes the last 1,000.00 owed.
    await recordSupplierPayment(
      {
        supplierId: supplier.id,
        date: new Date(Date.UTC(year, 2, 13)),
        method: "BANK_TRANSFER",
        reference: "REF-TEST",
        cashAccountId: null,
        amountPaid: "1000.00",
        allocations: [{ supplierBillId: bill.id, cashApplied: "1000.00", withholdingApplied: "0.00", withholdingRate: "0.0000" }],
      },
      admin,
      paymentProof,
    );
    // Voiding the 9,000.00 payment leaves 9,000.00 owed. Oldest first:
    // the 8,000.00 request fits again; restoring the 2,000.00 one too
    // would take the open total to 10,000.00 — more than is owed — so
    // it stays cancelled.
    await voidSupplierPayment(p1.id, "Bank rejected the transfer", admin);
    const bigAfter = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: big.id } });
    expect(bigAfter.status).toBe("APPROVED");
    expect(bigAfter.supplierPaymentId).toBeNull();
    expect(bigAfter.decisionNote).toBeNull();
    const smallAfter = await db.supplierPaymentRequest.findUniqueOrThrow({ where: { id: small.id } });
    expect(smallAfter.status).toBe("CANCELLED");
    expect(smallAfter.decisionNote).toContain("no longer fits");
    const rows = await db.$queryRaw<{ openTotal: string; paidTotal: string }[]>`
      SELECT
        (SELECT COALESCE(SUM(amount), 0) FROM SupplierPaymentRequest
          WHERE supplierBillId = ${bill.id} AND status IN ('PENDING', 'APPROVED')) AS openTotal,
        (SELECT COALESCE(SUM(a.cashApplied + a.withholdingApplied), 0) FROM SupplierPaymentAllocation a
          JOIN SupplierPayment p ON p.id = a.supplierPaymentId
          WHERE a.supplierBillId = ${bill.id} AND p.status = 'POSTED') AS paidTotal`;
    const totals2 = rows[0];
    if (!totals2) throw new Error("cap invariant query returned no rows");
    expect(Number(totals2.openTotal)).toBe(8000);
    expect(10000 - Number(totals2.paidTotal)).toBeGreaterThanOrEqual(Number(totals2.openTotal));
  });

});
