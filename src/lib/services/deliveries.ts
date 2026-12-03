// Sales order delivery records (DR number from BIR delivery receipt booklet).
// Cumulative delivered quantity can never exceed ordered quantity.
// ID sight-checked is stored ONLY as boolean + checked-by user id + timestamp.
// NEVER stores ID type, number or photo.

import { db, type Tx } from "../db";
import { writeAudit } from "../audit";
import { assertCan, assertCanVoid, type PermissionUser } from "../permissions";
import { bookletRangeError, formatBookletNumber, formatSerialDisplay, parseBookletSerial } from "../billing/booklet";
import { DocRuleError, DOC_TX, money, withTxRetry, ymd } from "../documents/common";
import { applyDelivery, checkDelivery, type OpenDeliveryLine } from "../sales-orders/delivery";
import { getSettingsSnapshot } from "../settings";
import type { DeliveryInput } from "../validation/deliveries";
import { voidReasonSchema } from "../validation/quotes";
import { normalizeSerialNumbers } from "../serials";
import { createAttachments, discardUploads, prepareUploads, type UploadFile } from "./attachments";
import { notifyOrderDelivered } from "../messaging/order-text-triggers";
import { notifyCustomerDeliveryRecorded } from "./customer-notify";
import { refreshSalesOrderCloseState } from "./sales-orders";
import { claimBookletSerial } from "./booklet";
import { assertPeriodOpen } from "./period-close";

export type DeliveryActor = PermissionUser & { id: string };

type LockedLine = { id: string; description: string; qty: string; deliveredQty: string };

async function lockSalesOrderRow(
  tx: Tx,
  salesOrderId: string,
): Promise<{ id: string; status: string; number: string }> {
  const so = await tx.$queryRaw<{ id: string; status: string; number: string }[]>`SELECT \`id\`, \`status\`, \`number\` FROM \`SalesOrder\` WHERE \`id\` = ${salesOrderId} FOR UPDATE`;
  if (!so[0]) throw new DocRuleError("Sales order not found.");
  return so[0];
}

function mapLockedLines(
  rows: { id: string; description: string; qty: unknown; deliveredQty: unknown }[],
): LockedLine[] {
  return rows.map((r) => ({
    id: r.id,
    description: r.description,
    qty: money(String(r.qty)),
    deliveredQty: money(String(r.deliveredQty ?? 0)),
  }));
}

/** Lock live SO lines for recording a delivery (closed and void SOs refused). */
async function lockForDelivery(
  tx: Tx,
  salesOrderId: string,
): Promise<{ status: string; number: string; lines: LockedLine[] }> {
  const so = await lockSalesOrderRow(tx, salesOrderId);
  if (so.status !== "OPEN") throw new DocRuleError("Cannot deliver on a closed or void sales order.");

  const rows = await tx.$queryRaw<{ id: string; description: string; qty: unknown; deliveredQty: unknown }[]>`SELECT \`id\`, \`description\`, \`qty\`, \`deliveredQty\` FROM \`SalesOrderItem\` WHERE \`salesOrderId\` = ${salesOrderId} AND \`removedAt\` IS NULL ORDER BY \`sortOrder\` FOR UPDATE`;
  return { status: so.status, number: so.number, lines: mapLockedLines(rows) };
}

/**
 * Lock the delivery's SO item rows for void — including removed lines, and
 * even when the sales order is already void (so deliveredQty can still reverse).
 */
async function lockLinesForVoidDelivery(
  tx: Tx,
  salesOrderId: string,
  itemIds: readonly string[],
): Promise<{ status: string; number: string; lines: LockedLine[] }> {
  const so = await lockSalesOrderRow(tx, salesOrderId);
  const lines: LockedLine[] = [];
  for (const itemId of itemIds) {
    const rows = await tx.$queryRaw<{ id: string; description: string; qty: unknown; deliveredQty: unknown }[]>`SELECT \`id\`, \`description\`, \`qty\`, \`deliveredQty\` FROM \`SalesOrderItem\` WHERE \`id\` = ${itemId} AND \`salesOrderId\` = ${salesOrderId} FOR UPDATE`;
    if (rows[0]) lines.push(...mapLockedLines(rows));
  }
  return { status: so.status, number: so.number, lines };
}

export async function recordDelivery(
  salesOrderId: string,
  input: DeliveryInput,
  actor: DeliveryActor,
  files: readonly UploadFile[] = [],
) {
  assertCan(actor, "edit_data");
  if (!input.drNumber || !input.drNumber.trim()) {
    throw new DocRuleError("DR number is required.", "drNumber");
  }
  const drRaw = input.drNumber.trim();
  const drSerial = parseBookletSerial(drRaw);
  if (drSerial == null) {
    throw new DocRuleError("Enter a whole booklet DR number (digits, optional DR prefix).", "drNumber");
  }
  const snap = await getSettingsSnapshot();
  const drRange = snap.settings.invoiceBooklet.deliveryReceipt;
  const drRangeErr = bookletRangeError(drSerial, drRange, "DR");
  if (drRangeErr) throw new DocRuleError(drRangeErr, "drNumber");

  const uploads = await prepareUploads(files);

  try {
    // Q16 S-95: order text AFTER the delivery transaction commits, never
    // inside it, so a text failure can never roll back the delivery.
    const delivery = await withTxRetry(() =>
      db.$transaction(async (tx) => {
        const so = await lockForDelivery(tx, salesOrderId);
        await assertPeriodOpen(tx, input.deliveryDate);
        const check = checkDelivery(so.lines as OpenDeliveryLine[], input.items);
        if (!check.ok) {
          const firstId = Object.keys(check.errors)[0];
          throw new DocRuleError(
            firstId ? (check.errors[firstId] ?? check.message) : check.message,
            firstId ? `items.${firstId}` : undefined,
          );
        }

        // Gap-lock spoiled unique key, then refuse any existing DR (incl. voided).
        await tx.$queryRaw`SELECT \`id\` FROM \`SpoiledBookletNumber\` WHERE \`type\` = 'DR' AND \`number\` = ${drSerial} FOR UPDATE`;
        const spoiled = await tx.spoiledBookletNumber.findFirst({
          where: { type: "DR", number: drSerial },
          select: { id: true },
        });
        const deliveries = await tx.delivery.findMany({ select: { drNumber: true } });
        const taken = deliveries.some((d) => parseBookletSerial(d.drNumber) === drSerial);
        if (spoiled) {
          throw new DocRuleError(
            `DR no. ${formatBookletNumber(drSerial)} is marked spoiled and cannot be used.`,
            "drNumber",
          );
        }
        if (taken) {
          throw new DocRuleError(
            `DR no. ${formatBookletNumber(drSerial)} is already used by another delivery.`,
            "drNumber",
          );
        }
        await claimBookletSerial(tx, "DR", drSerial);

        const now = new Date();
        const idCheckedAt = input.idSightChecked ? now : null;
        const idCheckedById = input.idSightChecked ? actor.id : null;

        const delivery = await tx.delivery.create({
          data: {
            salesOrderId,
            drNumber: drRaw,
            deliveryDate: input.deliveryDate,
            receivedBy: input.receivedBy ?? null,
            receivedDate: input.receivedDate ?? null,
            notes: input.notes ?? null,
            idSightChecked: input.idSightChecked === true,
            idCheckedById,
            idCheckedAt,
            createdById: actor.id,
            items: {
              create: check.entries.map((e) => ({
                salesOrderItemId: e.salesOrderItemId,
                qty: e.qty,
                // S-48: serials travel on the input item, not the checked entry.
                serialNumbers: normalizeSerialNumbers(input.items.find((i) => i.salesOrderItemId === e.salesOrderItemId)?.serialNumbers),
              })),
            },
          },
          include: { items: true },
        });

        const byId = new Map(so.lines.map((l) => [l.id, l]));
        for (const e of check.entries) {
          const line = byId.get(e.salesOrderItemId)!;
          line.deliveredQty = applyDelivery(line, e.qty, 1);
          await tx.salesOrderItem.update({
            where: { id: line.id },
            data: { deliveredQty: line.deliveredQty },
          });
        }

        await createAttachments(tx, uploads, { deliveryId: delivery.id }, actor.id);

        await writeAudit(tx, {
          userId: actor.id,
          entityType: "Delivery",
          entityId: delivery.id,
          action: "create",
          after: {
            drNumber: delivery.drNumber,
            salesOrder: so.number,
            deliveryDate: ymd(input.deliveryDate),
            receivedBy: input.receivedBy,
            receivedDate: ymd(input.receivedDate),
            idSightChecked: delivery.idSightChecked,
            items: check.entries.map((e) => ({
              line: byId.get(e.salesOrderItemId)!.description,
              qty: e.qty,
            })),
            attachments: uploads.length,
          },
        });

        // Audit A: a delivery can complete the order.
        await refreshSalesOrderCloseState(tx, salesOrderId, actor.id);
        return delivery;
      }, DOC_TX),
    );
    await notifyOrderDelivered(salesOrderId, delivery.id, actor.id);
    // Adoption item 16: delivery-recorded email to the customer
    // (post-commit, never throws).
    await notifyCustomerDeliveryRecorded(delivery.id, actor.id).catch(() => {});
    return delivery;
  } catch (e) {
    await discardUploads(uploads);
    throw e;
  }
}

/** Void a delivery record: reverses delivered quantities on the SO items. */
export async function voidDelivery(id: string, reason: string, actor: DeliveryActor) {
  assertCanVoid(actor);
  const parsedReason = voidReasonSchema.safeParse(reason);
  if (!parsedReason.success) {
    throw new DocRuleError(parsedReason.error.issues[0]?.message ?? "A reason is required.", "reason");
  }

  return withTxRetry(() =>
    db.$transaction(async (tx) => {
      // Lock the delivery row first so concurrent voids cannot both reverse qty.
      await tx.$queryRaw`SELECT \`id\` FROM \`Delivery\` WHERE \`id\` = ${id} FOR UPDATE`;
      const delivery = await tx.delivery.findUnique({
        where: { id },
        include: { items: true, salesOrder: true },
      });
      if (!delivery) throw new DocRuleError("Delivery record not found.");
      if (delivery.voidedAt) throw new DocRuleError("This delivery is already void.");
      await assertPeriodOpen(tx, delivery.deliveryDate);

      const itemIds = delivery.items.map((i) => i.salesOrderItemId);
      const so = await lockLinesForVoidDelivery(tx, delivery.salesOrderId, itemIds);
      const byId = new Map(so.lines.map((l) => [l.id, l]));

      for (const item of delivery.items) {
        const line = byId.get(item.salesOrderItemId);
        if (!line) {
          throw new DocRuleError("A line of this delivery is missing from the sales order.");
        }
        line.deliveredQty = applyDelivery(line, money(item.qty), -1);
        await tx.salesOrderItem.update({
          where: { id: line.id },
          data: { deliveredQty: line.deliveredQty },
        });
      }

      const now = new Date();
      const updated = await tx.delivery.update({
        where: { id },
        data: {
          voidedAt: now,
          voidReason: parsedReason.data,
        },
      });

      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Delivery",
        entityId: id,
        action: "void",
        after: {
          voidedAt: now,
          voidReason: parsedReason.data,
        },
      });

      // Audit A: voiding a delivery can reopen a closed order.
      await refreshSalesOrderCloseState(tx, delivery.salesOrderId, actor.id);
      return updated;
    }, DOC_TX),
  );
}

export async function listSalesOrderDeliveries(salesOrderId: string) {
  return db.delivery.findMany({
    where: { salesOrderId },
    orderBy: [{ deliveryDate: "desc" }, { createdAt: "desc" }],
    include: {
      items: {
        include: { salesOrderItem: { select: { id: true, description: true, unit: true } } },
      },
      attachments: { where: { archivedAt: null }, orderBy: { createdAt: "desc" } },
      idCheckedBy: { select: { id: true, name: true } },
      createdBy: { select: { id: true, name: true } },
    },
  });
}

/**
 * Finding 200 (Step 5 task 6.1): global-search rows for deliveries.
 * A delivery's number is its hand-written DR booklet serial, stored as the
 * exact string staff typed ("DR-5", "5", "DR-005" are the same serial), so
 * a query that parses as a booklet serial also matches by parsed serial —
 * a plain `contains` on the raw string would miss the other spellings.
 * Rows carry NO amount: deliveries carry no prices by design (the same
 * treatment the Receiving group uses), so there is no cost data to fence.
 */
export async function searchDeliveries(qRaw: string) {
  const q = qRaw.trim();
  if (!q) return [];
  const serial = parseBookletSerial(q);
  const rows = await db.delivery.findMany({
    where: {
      OR: [
        { drNumber: { contains: q } },
        ...(serial != null ? [{ drNumber: { contains: String(serial) } } as const] : []),
        { salesOrder: { number: { contains: q } } },
        { salesOrder: { customer: { name: { contains: q } } } },
      ],
    },
    include: {
      salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
    },
    orderBy: [{ deliveryDate: "desc" }, { createdAt: "desc" }],
    take: 50,
  });
  let merged = rows;
  if (serial != null) {
    // Precision (fix round): the broad query above takes the 50 newest
    // substring matches BEFORE the parsed-serial filter runs, so an older
    // delivery carrying the exact serial could be crowded out and never
    // considered. Fetch the plausible stored spellings of the parsed serial
    // directly (staff type the serial as "5", "DR-5" or padded "DR-005")
    // and merge them in, deduped by id, before filtering and capping.
    const spellings = [
      ...new Set(
        [
          String(serial),
          `DR-${serial}`,
          `DR${serial}`,
          formatSerialDisplay(String(serial)),
          formatSerialDisplay(`DR-${serial}`),
        ].filter((x): x is string => !!x),
      ),
    ];
    const exactRows = await db.delivery.findMany({
      where: { drNumber: { in: spellings } },
      include: {
        salesOrder: { select: { id: true, number: true, customer: { select: { name: true } } } },
      },
      orderBy: [{ deliveryDate: "desc" }, { createdAt: "desc" }],
    });
    const seen = new Set(rows.map((r) => r.id));
    merged = [...rows, ...exactRows.filter((r) => !seen.has(r.id))];
  }
  const ql = q.toLowerCase();
  const matched =
    serial == null
      ? merged
      : merged.filter(
          (r) =>
            parseBookletSerial(r.drNumber) === serial ||
            r.drNumber.toLowerCase().includes(ql) ||
            r.salesOrder.number.toLowerCase().includes(ql) ||
            r.salesOrder.customer.name.toLowerCase().includes(ql),
        );
  // Precision (fix round): when the query parses as a booklet serial, exact
  // parsed-serial matches rank BEFORE substring/other matches (stable sort,
  // so the existing newest-first order is kept inside each rank). Non-serial
  // queries keep the plain newest-first house order unchanged.
  const ranked =
    serial == null
      ? matched
      : [...matched].sort(
          (a, b) =>
            (parseBookletSerial(a.drNumber) === serial ? 0 : 1) -
            (parseBookletSerial(b.drNumber) === serial ? 0 : 1),
        );
  return ranked.slice(0, 25).map((d) => ({
    id: d.id,
    drNumber: d.drNumber,
    deliveryDate: ymd(d.deliveryDate)!,
    status: d.voidedAt ? "Void" : "Delivered",
    salesOrderId: d.salesOrder.id,
    salesOrderNumber: d.salesOrder.number,
    customerName: d.salesOrder.customer.name,
  }));
}
