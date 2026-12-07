// Quotes: create, edit, mark sent / lost, void, convert to sales order, email
// draft. Every function checks permissions itself (server-side), runs in one
// transaction with its audit row, and never deletes anything.

import { Prisma, type Quote, type QuoteItem, type QuoteItemComponent } from "@prisma/client";
import { db, type Tx } from "../db";
import { writeAudit } from "../audit";
import { duplicateConfirmNote, type NameMatch } from "../duplicates";
import { resolveBusinessForWrite } from "./businesses";
import { ensureAutoDraft } from "../store-catalogue/auto-draft";
import { computeSkuDivergences, sameFieldSet, skuLineFields } from "../store-catalogue/divergence";
import { addDays, manilaToday } from "../format";
import { assertCan, assertCanApprove, assertCanVoid, can, canSeeCosts, type PermissionUser } from "../permissions";
import { getSettingsSnapshot, getSettingsVersion } from "../settings";
import { allocateDocNumber, ensureSeries } from "../documents/series";
import {
  auditItems,
  DocRuleError,
  DOC_TX,
  money,
  requireMatchingUpdatedAt,
  STALE_EDIT_MESSAGE_QUOTE,
  withholdingCodes,
  withTxRetry,
  ymd,
} from "../documents/common";
import {
  quoteApprovalClearData,
  quoteMoneyFieldsChanged,
  quoteNotApprovedError,
} from "../quotes/approval";
import { approvalReasons, docTotals, supplierCostStateFromSupplierTotals, withholdingSnapshotFromLines, type WithholdingSnapshot } from "../quotes/calc";
import { componentData, itemData, planItems, type PlannedItem } from "../quotes/items";
import { preserveLegacyWithholdingOnSave } from "../quotes/legacy-withholding";
import { parseWithholdingPick } from "../quotes/withholding-defaults";
import { formatAddress } from "../addresses/format";
import { generateUniqueTrackingRef } from "../tracking-ref";
import {
  QUOTE_ZERO_TOTAL_ERROR,
  quoteTotalIsPositive,
  voidReasonSchema,
  type AcceptanceInput,
  type ConvertInput,
  type ItemInput,
  type QuoteInput,
} from "../validation/quotes";
import { buildWithholdingSnapshot, listWithholdingRates, snapshotList } from "./withholding";
import { notifyOrderConfirmed } from "../messaging/order-text-triggers";
import { notifyQuoteApproved, notifySalesOrderConfirmed } from "./alerts";
import { notifyPushForSection } from "./push";
import { assertPeriodOpen } from "./period-close";
import { autoCloseReminders } from "./reminders";

export type DocActor = PermissionUser & { id: string };

type QuoteWithItems = Quote & { items: (QuoteItem & { components?: QuoteItemComponent[] })[] };

export const EDITABLE_QUOTE_STATUSES = ["DRAFT", "SENT"] as const;

/** Draft / unsent only — sent and later statuses keep a frozen company snapshot. */
export function quoteCanRefreshCompanyDetails(status: Quote["status"]): boolean {
  return status === "DRAFT";
}

export function quoteAudit(q: QuoteWithItems) {
  return {
    number: q.number,
    status: q.status,
    approvalStatus: q.approvalStatus,
    approvedById: q.approvedById,
    approvedAt: q.approvedAt ? q.approvedAt.toISOString() : null,
    rejectedById: q.rejectedById,
    rejectedAt: q.rejectedAt ? q.rejectedAt.toISOString() : null,
    rejectReason: q.rejectReason,
    customerId: q.customerId,
    contactId: q.contactId,
    date: ymd(q.date),
    validUntil: ymd(q.validUntil),
    terms: q.terms,
    notes: q.notes,
    internalNotes: q.internalNotes,
    subject: q.subject,
    buyerPoNo: q.buyerPoNo,
    settingsVersionId: q.settingsVersionId,
    withholding: withholdingCodes(snapshotList(q.withholding)),
    withholdingPick: parseWithholdingPick(q.withholdingPick),
    contractPrice: money(q.contractPrice),
    withholdingTotal: money(q.withholdingTotal),
    netReceived: money(q.netReceived),
    supplierCost: money(q.supplierCost),
    netMargin: money(q.netMargin),
    netMarginPct: money(q.netMarginPct),
    items: auditItems(q.items.filter((i) => !i.removedAt)),
  };
}

/** Approval reasons for a quote's stored totals under its PINNED settings. */
async function storedApprovalReasons(
  quote: Pick<Quote, "contractPrice" | "netMarginPct" | "settingsVersionId"> & {
    items: readonly Pick<QuoteItem, "supplierTotal">[];
  },
): Promise<string[]> {
  const snap = (await getSettingsVersion(quote.settingsVersionId)) ?? (await getSettingsSnapshot());
  return approvalReasons(
    {
      contractPrice: money(quote.contractPrice),
      netMarginPct: money(quote.netMarginPct),
      supplierCostState: supplierCostStateFromSupplierTotals(quote.items.map((i) => money(i.supplierTotal))),
    },
    snap.settings.approval,
  );
}

/**
 * Prompt model (finding F5, Jerwin's decision 2026-11-18): APPROVED and
 * NOT_REQUIRED quotes send freely, and so does a PENDING quote whose numbers
 * trip no threshold (its state catches up on the next money edit). A PENDING
 * quote WITH reasons: an Approver/Admin who confirmed the prompt may proceed
 * — the caller records the approval and the returned reasons in its audit
 * entry; an Approver who has not confirmed gets an error naming the reasons;
 * a Staff-only user keeps waiting for a real approver. REJECTED never sends.
 * Returns the confirmed-override reasons, or null when no override happened.
 */
async function assertQuoteSendable(
  quote: Pick<Quote, "approvalStatus" | "contractPrice" | "netMarginPct" | "settingsVersionId"> & {
    items: readonly Pick<QuoteItem, "supplierTotal">[];
  },
  actor: DocActor,
  opts: { confirmedWarnings?: boolean } = {},
): Promise<string[] | null> {
  if (quote.approvalStatus === "APPROVED" || quote.approvalStatus === "NOT_REQUIRED") return null;
  if (quote.approvalStatus === "REJECTED") throw new DocRuleError(quoteNotApprovedError("REJECTED")!);
  const reasons = await storedApprovalReasons(quote);
  if (reasons.length === 0) return null;
  if (can(actor, "approve")) {
    if (opts.confirmedWarnings) return reasons;
    throw new DocRuleError(
      `This quote needs approval: ${reasons.join("; ")}. Confirm the warning to send it anyway, or approve the quote first.`,
    );
  }
  throw new DocRuleError(quoteNotApprovedError("PENDING")!);
}

/** Approval fields written when an approver confirms the prompt at send/convert time. */
function overrideApprovalData(actor: DocActor) {
  return { approvalStatus: "APPROVED" as const, approvedById: actor.id, approvedAt: new Date() };
}

/**
 * Money fields. When picks are non-empty, breakdown is one row per pick
 * (whole-total rates as their own lines) and withholdingTotal = sum of parts.
 */
function totalsData(items: PlannedItem[], picks: WithholdingSnapshot[] = []) {
  const t = docTotals(items, picks.length ? picks : undefined);
  return {
    contractPrice: t.contractPrice,
    withholdingTotal: t.withholdingTotal,
    netReceived: t.netReceived,
    supplierCost: t.supplierCost,
    netMargin: t.netMargin,
    netMarginPct: t.netMarginPct,
  };
}

/** Document JSON: pick snapshots when picks drive the math; else line-derived summary. */
function withholdingFromItems(items: PlannedItem[], picks: WithholdingSnapshot[] = []) {
  if (picks.length) return picks;
  return withholdingSnapshotFromLines(items);
}

/**
 * Resolve quote-level pick codes → rate snapshots (skip unknown/inactive on copy).
 * null pick → empty snapshots (0 WH); [] → empty; [codes] → active rates.
 */
async function resolvePickSnapshots(codes: string[] | null): Promise<WithholdingSnapshot[]> {
  if (!codes || codes.length === 0) return [];
  const current = await listWithholdingRates(db, { activeOnly: false });
  return buildWithholdingSnapshot(codes, current, [], { skipUnknown: true });
}

/** Decide the stored withholdingPick JSON from the input + existing quote/customer. */
function resolveWithholdingPickInput(
  input: QuoteInput,
  fallback: string[] | null,
): string[] | null {
  if (input.withholdingExplicitNone === true) return [];
  if (input.withholdingCodes === null) return null;
  if (input.withholdingCodes !== undefined) return [...new Set(input.withholdingCodes)];
  return fallback;
}

async function lockQuote(tx: Tx, id: string): Promise<QuoteWithItems> {
  await tx.$queryRaw`SELECT \`id\` FROM \`Quote\` WHERE \`id\` = ${id} FOR UPDATE`;
  const q = await tx.quote.findUnique({
    where: { id },
    include: { items: { where: { removedAt: null }, include: { components: { where: { removedAt: null }, orderBy: { sortOrder: "asc" } } } } },
  });
  if (!q) throw new DocRuleError("Quote not found.");
  return q;
}

async function checkCustomerAndContact(customerId: string, contactId: string | null, opts: { allowInactiveCustomerId?: string } = {}) {
  const customer = await db.customer.findUnique({ where: { id: customerId } });
  if (!customer || (!customer.active && customer.id !== opts.allowInactiveCustomerId)) {
    throw new DocRuleError("Pick an active customer.", "customerId");
  }
  if (contactId) {
    const contact = await db.contact.findUnique({ where: { id: contactId } });
    if (!contact || contact.customerId !== customer.id || !contact.active) {
      throw new DocRuleError("Pick an active contact of this customer.", "contactId");
    }
  }
  return customer;
}

/** Catalog links must point at real items (only the picker can set them). */
export async function checkItems(items: readonly Pick<ItemInput, "itemId">[]) {
  const ids = [...new Set(items.map((i) => i.itemId).filter((v): v is string => !!v))];
  if (!ids.length) return;
  const found = await db.item.count({ where: { id: { in: ids } } });
  if (found !== ids.length) throw new DocRuleError("One of the linked products no longer exists. Pick again.", "items");
}

/**
 * Catalog Step 3 + the 2026-11-09 rule (Jerwin): a line carrying the
 * "Add to Items" marker (newCatalog present, no link yet) gets a catalog
 * item created in the same transaction, and the line links to it — even
 * when every drawer field is blank, because using the drawer IS the intent.
 * Lines without the marker stay free-text. Returns the item id per input
 * index (null = no link). Runs inside the quote transaction so a failed
 * save never leaves an orphan catalog row.
 */
async function resolveNewCatalogItems(
  tx: Tx,
  inputs: readonly ItemInput[],
  opts?: {
    actorId?: string;
    confirmedItemDuplicates?: ReadonlyMap<number, NameMatch[]>;
    /** SKU-keyed (lowercase) confirmed divergences from the action layer's
     * gate: skuKey -> the differing Item-defining fields that were shown. */
    confirmedSkuDivergences?: ReadonlyMap<string, readonly string[]>;
  },
): Promise<(string | null)[]> {
  const blankToNull = (v: string | null | undefined) => (v == null || v === "" ? null : v);
  // Catalogue plan §3.4 (G1 + the intra-save and divergence rules): the
  // service re-verifies divergence inside the transaction — an unconfirmed
  // divergence that reaches here is refused, never minted.
  const divergenceLines = inputs
    .filter((i) => !i.itemId && i.newCatalog)
    .map((i) => ({
      sku: blankToNull(i.newCatalog!.sku),
      fields: skuLineFields({
        name: i.description,
        brand: i.newCatalog!.brand,
        model: i.newCatalog!.model,
        category: i.newCatalog!.category,
        unit: i.unit,
        kind: i.kind,
        details: i.newCatalog!.details,
      }),
    }));
  const divergences = computeSkuDivergences(divergenceLines);
  for (const d of divergences) {
    // The confirmation is bound to the field set that was DISPLAYED for
    // this SKU (review round 1, fix 7): a SKU that now diverges on a new
    // field is not covered by the old confirmation and is refused here —
    // the warning must be shown again.
    const confirmedFields = opts?.confirmedSkuDivergences?.get(d.skuKey);
    if (!confirmedFields || !sameFieldSet(confirmedFields, d.fields)) {
      throw new DocRuleError(
        `SKU ${d.sku}: the new-product lines with this SKU differ on ${d.fields.join(", ")}. Confirm the difference to save — the first line's details will be used for the new Item.`,
        "items",
      );
    }
  }
  const divergenceByKey = new Map(divergences.map((d) => [d.skuKey, d]));

  const out: (string | null)[] = [];
  const groupItemBySku = new Map<string, string>();
  const createdThisSave = new Set<string>();
  for (const [index, input] of inputs.entries()) {
    if (input.itemId) {
      out.push(input.itemId);
      continue;
    }
    if (!input.newCatalog) {
      out.push(null);
      continue;
    }
    const nc = input.newCatalog!;
    const sku = blankToNull(nc.sku);
    const skuKey = sku ? sku.toLowerCase() : null;
    // Intra-save grouping: later lines of a SKU group resolve to the Item
    // the first line created — one product, not a collision.
    if (skuKey && groupItemBySku.has(skuKey)) {
      out.push(groupItemBySku.get(skuKey)!);
      continue;
    }
    if (sku) {
      // The assertion judges against Items that existed before this save
      // began (ids minted by this save are excluded).
      const holder = await tx.item.findFirst({
        where: {
          sku: { equals: sku },
          ...(createdThisSave.size ? { NOT: { id: { in: [...createdThisSave] } } } : {}),
        },
        select: { name: true },
      });
      if (holder) {
        throw new DocRuleError(`SKU ${sku} is already used by ${holder.name}. Pick a different SKU, or use that product instead.`, "items");
      }
    }
    const created = await tx.item.create({
      data: {
        name: input.description.trim(),
        brand: blankToNull(nc.brand),
        model: blankToNull(nc.model),
        category: blankToNull(nc.category),
        sku,
        unit: input.unit.trim(),
        kind: input.kind,
        details: blankToNull(nc.details),
        // The price just quoted becomes the product's default, so the next
        // quote pre-fills it instead of starting blank (2026-11-08).
        defaultUnitPrice: input.unitPrice,
      },
    });
    createdThisSave.add(created.id);
    if (skuKey) groupItemBySku.set(skuKey, created.id);
    // Finding 1364 + the divergence gate: a save confirmed past either
    // warning records it on the created Item's create audit row (the
    // unconfirmed paths never reach here — both layers refuse first).
    const confirmed = opts?.confirmedItemDuplicates?.get(index);
    const divergence = skuKey ? divergenceByKey.get(skuKey) : undefined;
    const confirmedFields = divergence ? opts?.confirmedSkuDivergences?.get(divergence.skuKey) : undefined;
    const divergenceConfirmed =
      divergence && confirmedFields && sameFieldSet(confirmedFields, divergence.fields) ? divergence : undefined;
    if (opts?.actorId && (confirmed || divergenceConfirmed)) {
      await writeAudit(tx, {
        userId: opts.actorId,
        entityType: "Item",
        entityId: created.id,
        action: "create",
        after: {
          ...created,
          ...(confirmed ? { duplicateNameWarningConfirmed: duplicateConfirmNote(confirmed) } : {}),
          ...(divergenceConfirmed
            ? { skuDivergenceWarningConfirmed: { sku: divergenceConfirmed.sku, fields: divergenceConfirmed.fields } }
            : {}),
        },
      });
    }
    // Detail plan §4: a quote-created GOODS Item also gets its unpublished
    // catalogue draft in the same transaction (SERVICES never does).
    if (opts?.actorId) await ensureAutoDraft(tx, created, opts.actorId);
    out.push(created.id);
  }
  return out;
}

/** Suppliers on items must exist (only cost users can set them). */
export async function checkSuppliers(items: readonly Pick<ItemInput, "supplierId">[]) {
  const ids = [...new Set(items.map((i) => i.supplierId).filter((v): v is string => !!v))];
  if (!ids.length) return;
  const found = await db.supplier.count({ where: { id: { in: ids } } });
  if (found !== ids.length) throw new DocRuleError("One of the suppliers no longer exists. Pick again.", "items");
}

/** Preparer picker: the chosen preparer must be a real, active staff user. */
async function checkPreparedBy(id: string) {
  const found = await db.user.count({ where: { id, active: true } });
  if (found !== 1) throw new DocRuleError("Pick a staff member to prepare this quote.", "preparedById");
}

/**
 * Delivery address pick (2026-11-08): the address must be one of the
 * customer's saved, unarchived addresses — the same rule conversion uses.
 * Returns the id plus the text snapshot stored on the quote, so later edits
 * to the address record never change the saved quote.
 */
async function resolveDeliveryPick(customerId: string, addressId: string) {
  const address = await db.address.findFirst({
    where: { id: addressId, customerId, archivedAt: null },
  });
  if (!address) {
    throw new DocRuleError("That delivery address doesn't belong to this customer.", "deliveryAddressId");
  }
  return { deliveryAddressId: address.id, deliveryAddressText: formatAddress(address, { multiline: true }) };
}

// ---------------------------------------------------------------------------
// Create / edit
// ---------------------------------------------------------------------------

export async function createQuote(
  input: QuoteInput,
  actor: DocActor,
  opts?: { confirmedItemDuplicates?: ReadonlyMap<number, NameMatch[]>; confirmedSkuDivergences?: ReadonlyMap<string, readonly string[]> },
): Promise<QuoteWithItems> {
  assertCan(actor, "edit_data");
  const withCosts = canSeeCosts(actor);
  const snap = await getSettingsSnapshot();
  const customer = await checkCustomerAndContact(input.customerId, input.contactId);
  if (withCosts) await checkSuppliers(input.items);
  await checkItems(input.items);
  // Business entity: NULL = own company. Tagging another business is
  // Admin/Approver-only and the business must be active (resolveBusinessForWrite).
  const businessId = await resolveBusinessForWrite(db, input.businessId, actor);
  // Preparer picker: the chosen preparer, else the creator.
  const preparedById = input.preparedById ?? actor.id;
  await checkPreparedBy(preparedById);
  // Delivery pick: validate ownership and snapshot the text (null = no pick).
  const delivery = input.deliveryAddressId
    ? await resolveDeliveryPick(customer.id, input.deliveryAddressId)
    : { deliveryAddressId: null, deliveryAddressText: null };

  // Copy the customer's saved pick unless the payload overrides it.
  const customerPick = parseWithholdingPick(customer.defaultWithholding);
  const pick = resolveWithholdingPickInput(input, customerPick);
  const pickSnapshots = await resolvePickSnapshots(pick);
  // Line rates drive totals; document withholding JSON is a read-only summary.
  const { items } = planItems([], input.items, withCosts, {
    lots: true,
    withholdingPicks: pickSnapshots,
    // Always apply the pick on create so blank lines get the customer's rates.
    reapplyWithholding: input.reapplyWithholding === true || input.items.every((i) => i.withholdingRate === undefined),
  });
  // Picks drive breakdown unless any line is an explicit staff override.
  const hasLineOverride = items.some((i) => i.withholdingOverride);
  const usePicks = pickSnapshots.length > 0 && !hasLineOverride;
  const withholding = usePicks
    ? withholdingFromItems(items, pickSnapshots)
    : withholdingFromItems(items);
  const moneyTotals = usePicks ? totalsData(items, pickSnapshots) : totalsData(items);
  // S-78: no API path may save a ₱0 quote — the schema blocks it first, this
  // guards any caller that bypasses validation.
  if (!quoteTotalIsPositive(moneyTotals.contractPrice)) throw new DocRuleError(QUOTE_ZERO_TOTAL_ERROR);
  // Prompt model (F5): a quote that trips no approval threshold needs no
  // approval; anything else starts out waiting for it.
  const createReasons = approvalReasons(
    {
      contractPrice: moneyTotals.contractPrice,
      netMarginPct: moneyTotals.netMarginPct,
      supplierCostState: supplierCostStateFromSupplierTotals(items.map((i) => i.supplierTotal)),
    },
    snap.settings.approval,
  );
  const validUntil =
    input.validUntil ??
    (input.validForDays != null
      ? addDays(input.date, input.validForDays)
      : addDays(input.date, snap.settings.quotes.defaultValidityDays));
  const year = input.date.getUTCFullYear();
  const format = snap.settings.numbering.quote;

  await ensureSeries(db, "QUOTE", year, format);
  const createdQuote = await withTxRetry(() =>
    db.$transaction(async (tx) => {
      const number = await allocateDocNumber(tx, "QUOTE", year, format);
      // New-catalog lines get their item created here; planned items share
      // input order, so the resolved ids line up by index.
      const catalogIds = await resolveNewCatalogItems(tx, input.items, {
        actorId: actor.id,
        confirmedItemDuplicates: opts?.confirmedItemDuplicates,
        confirmedSkuDivergences: opts?.confirmedSkuDivergences,
      });
      const quote = await tx.quote.create({
        data: {
          number,
          businessId,
          customerId: customer.id,
          contactId: input.contactId,
          date: input.date,
          validUntil,
          terms: input.terms,
          notes: input.notes,
          internalNotes: input.internalNotes ?? null,
          deliveryNotes: input.deliveryNotes ?? null,
          warrantyNotes: input.warrantyNotes ?? null,
          leadTimeDays: input.leadTimeDays ?? null,
          subject: input.subject ?? null,
          buyerPoNo: input.buyerPoNo ?? null,
          deliveryAddressId: delivery.deliveryAddressId,
          deliveryAddressText: delivery.deliveryAddressText,
          settingsVersionId: snap.versionId,
          withholding: withholding as unknown as Prisma.InputJsonValue,
          withholdingPick: pick === null ? Prisma.DbNull : (pick as unknown as Prisma.InputJsonValue),
          ...moneyTotals,
          approvalStatus: createReasons.length === 0 ? "NOT_REQUIRED" : "PENDING",
          createdById: actor.id,
          preparedById,
          updatedById: actor.id,
          items: {
            create: items.map((p, idx) => ({
              ...itemData(p),
              isLot: p.isLot,
              itemId: catalogIds[idx] ?? p.itemId,
              components: p.isLot
                ? { create: p.components.map((c, ci) => ({ ...componentData(c), sortOrder: ci + 1 })) }
                : undefined,
            })),
          },
        },
        include: { items: true },
      });
      await writeAudit(tx, { userId: actor.id, entityType: "Quote", entityId: quote.id, action: "create", after: quoteAudit(quote) });
      return quote;
    }, DOC_TX),
  );
  // Phase 3 P3-E (#64): a quote created already waiting for approval
  // pushes the approvals section (post-commit, never throws).
  if (createdQuote.approvalStatus === "PENDING") {
    await notifyPushForSection("approvals").catch(() => {});
  }
  return createdQuote;
}

/**
 * S-55: Duplicate / New revision. Copies a quote into a fresh DRAFT with a
 * new number, verbatim lines (prices, costs, withholding), totals and notes.
 * Approval, sent state and the buyer PO number are NOT carried over — the
 * copy is a new document. Under the prompt model (F5) its approval state is
 * computed fresh from the copied numbers: NOT_REQUIRED when nothing trips a
 * threshold, PENDING otherwise.
 * `revision` is 1 for a duplicate, original + 1 for a new revision.
 * A new revision also stamps `revisionChainId` (the chain's Rev 1 quote
 * id) so the quote page can link the whole revision chain (Phase 2 #5).
 */
export async function copyQuote(id: string, actor: DocActor, revision: number): Promise<QuoteWithItems> {
  assertCan(actor, "edit_data");
  const original = await db.quote.findUnique({
    where: { id },
    include: {
      items: {
        where: { removedAt: null },
        orderBy: { sortOrder: "asc" },
        include: { components: { where: { removedAt: null }, orderBy: { sortOrder: "asc" } } },
      },
    },
  });
  if (!original) throw new DocRuleError("Quote not found.");
  if (original.status === "VOID") throw new DocRuleError("A void quote cannot be copied.");
  const snap = await getSettingsSnapshot();
  const today = manilaToday();
  const year = today.getUTCFullYear();
  const format = snap.settings.numbering.quote;
  await ensureSeries(db, "QUOTE", year, format);
  const createdCopy = await withTxRetry(() =>
    db.$transaction(async (tx) => {
      const number = await allocateDocNumber(tx, "QUOTE", year, format);
      const copy = await tx.quote.create({
        data: {
          number,
          revision,
          // Phase 2 #5: a new revision (revision > 1) joins the original's
          // chain; a plain duplicate (revision 1) starts no chain.
          revisionChainId: revision > 1 ? (original.revisionChainId ?? original.id) : null,
          businessId: original.businessId,
          customerId: original.customerId,
          contactId: original.contactId,
          date: today,
          validUntil: addDays(today, snap.settings.quotes.defaultValidityDays),
          terms: original.terms,
          notes: original.notes,
          internalNotes: original.internalNotes,
          leadTimeDays: original.leadTimeDays,
          subject: original.subject,
          // The copy keeps the delivery pick + its snapshot (same customer).
          deliveryAddressId: original.deliveryAddressId,
          deliveryAddressText: original.deliveryAddressText,
          buyerPoNo: null,
          settingsVersionId: snap.versionId,
          withholding: original.withholding as unknown as Prisma.InputJsonValue,
          withholdingPick: original.withholdingPick as unknown as Prisma.InputJsonValue,
          contractPrice: original.contractPrice,
          withholdingTotal: original.withholdingTotal,
          netReceived: original.netReceived,
          supplierCost: original.supplierCost,
          netMargin: original.netMargin,
          netMarginPct: original.netMarginPct,
          approvalStatus:
            approvalReasons(
              {
                contractPrice: money(original.contractPrice),
                netMarginPct: money(original.netMarginPct),
                supplierCostState: supplierCostStateFromSupplierTotals(original.items.map((i) => money(i.supplierTotal))),
              },
              snap.settings.approval,
            ).length === 0
              ? "NOT_REQUIRED"
              : "PENDING",
          createdById: actor.id,
          preparedById: actor.id,
          updatedById: actor.id,
          items: {
            create: original.items.map((item) => ({
              sortOrder: item.sortOrder,
              description: item.description,
              kind: item.kind,
              qty: item.qty,
              unit: item.unit,
              supplierId: item.supplierId,
              itemId: item.itemId,
              isLot: item.isLot,
              components: item.isLot
                ? {
                    create: (item.components ?? []).map((c) => ({
                      sortOrder: c.sortOrder,
                      itemId: c.itemId,
                      description: c.description,
                      qty: c.qty,
                      unit: c.unit,
                      supplierId: c.supplierId,
                      unitCost: c.unitCost,
                    })),
                  }
                : undefined,
              supplierUnitCost: item.supplierUnitCost,
              unitPrice: item.unitPrice,
              total: item.total,
              supplierTotal: item.supplierTotal,
              margin: item.margin,
              withholdingRate: item.withholdingRate,
              withholdingAtc: item.withholdingAtc,
              withholdingOverride: item.withholdingOverride,
            })),
          },
        },
        include: { items: true },
      });
      await writeAudit(tx, { userId: actor.id, entityType: "Quote", entityId: copy.id, action: "create", after: quoteAudit(copy) });
      return copy;
    }, DOC_TX),
  );
  // Phase 3 P3-E (#64): a copy/revision that starts out waiting for
  // approval pushes the approvals section (post-commit, never throws).
  if (createdCopy.approvalStatus === "PENDING") {
    await notifyPushForSection("approvals").catch(() => {});
  }
  return createdCopy;
}

export async function updateQuote(
  id: string,
  input: QuoteInput,
  actor: DocActor,
  opts?: { confirmedItemDuplicates?: ReadonlyMap<number, NameMatch[]>; confirmedSkuDivergences?: ReadonlyMap<string, readonly string[]> },
): Promise<QuoteWithItems> {
  assertCan(actor, "edit_data");
  const withCosts = canSeeCosts(actor);
  const current = await db.quote.findUnique({ where: { id } });
  if (!current) throw new DocRuleError("Quote not found.");
  await checkCustomerAndContact(input.customerId, input.contactId, { allowInactiveCustomerId: current.customerId });
  if (withCosts) await checkSuppliers(input.items);
  await checkItems(input.items);
  // Business entity: omitted → keep the stored tag; a change re-validates
  // (Admin/Approver-only, active businesses only). Editable quotes are
  // never WON, so the tag can still move here; after conversion the SO's
  // Admin reclassify is the path.
  const businessData: { businessId?: string | null } = {};
  if (input.businessId !== undefined && input.businessId !== current.businessId) {
    businessData.businessId = await resolveBusinessForWrite(db, input.businessId, actor);
  }
  // Preparer picker: omitted → keep the stored preparer; null → back to the
  // creator; a NEW value must be an active staff user. The stored preparer
  // may have been turned off since — saving without changing it stays valid.
  const preparedByData: { preparedById?: string | null } = {};
  if (input.preparedById !== undefined) {
    if (input.preparedById === null) preparedByData.preparedById = null;
    else if (input.preparedById !== current.preparedById) {
      await checkPreparedBy(input.preparedById);
      preparedByData.preparedById = input.preparedById;
    }
  }
  // Delivery pick: omitted → keep the stored pick; null → clear it; a NEW
  // id is validated against the (possibly changed) customer and
  // re-snapshotted. The same id keeps the stored snapshot text, so editing
  // the address record later never rewrites this quote.
  const deliveryData: { deliveryAddressId?: string | null; deliveryAddressText?: string | null } = {};
  if (input.deliveryAddressId !== undefined) {
    if (input.deliveryAddressId === null) {
      deliveryData.deliveryAddressId = null;
      deliveryData.deliveryAddressText = null;
    } else if (input.deliveryAddressId !== current.deliveryAddressId || input.customerId !== current.customerId) {
      Object.assign(deliveryData, await resolveDeliveryPick(input.customerId, input.deliveryAddressId));
    }
  }

  const updated = await withTxRetry(() =>
    db.$transaction(async (tx) => {
      const before = await lockQuote(tx, id);
      if (!(EDITABLE_QUOTE_STATUSES as readonly string[]).includes(before.status)) {
        throw new DocRuleError("Only draft or sent quotes can be edited.");
      }
      // Stale-edit guard: the quote editor always sends the updatedAt it
      // loaded; when a token is present, refuse before any line writes if
      // the row moved since (the SO / PO guard). A tokenless save claims no
      // loaded version — it keeps the old last-writer-wins behaviour.
      if (input.updatedAt !== undefined) {
        requireMatchingUpdatedAt(before.updatedAt, input.updatedAt, STALE_EDIT_MESSAGE_QUOTE);
      }
      const stored = before.items.map((i) => ({
        id: i.id,
        kind: i.kind,
        supplierId: i.supplierId,
        supplierUnitCost: money(i.supplierUnitCost),
        isLot: i.isLot,
        components: (i.components ?? []).map((c) => ({
          itemId: c.itemId,
          description: c.description,
          qty: money(c.qty),
          unit: c.unit,
          supplierId: c.supplierId,
          unitCost: money(c.unitCost),
        })),
        withholdingRate: i.withholdingRate != null ? Number(i.withholdingRate).toFixed(4) : null,
        withholdingAtc: i.withholdingAtc,
        withholdingOverride: i.withholdingOverride,
      }));
      // New-catalog lines get their item created here, before planning.
      const catalogIds = await resolveNewCatalogItems(tx, input.items, {
        actorId: actor.id,
        confirmedItemDuplicates: opts?.confirmedItemDuplicates,
        confirmedSkuDivergences: opts?.confirmedSkuDivergences,
      });
      const inputsWithCatalog = input.items.map((inp, idx) => ({ ...inp, itemId: catalogIds[idx] ?? inp.itemId ?? null }));
      const existingPick = parseWithholdingPick(before.withholdingPick);
      const pick = resolveWithholdingPickInput(input, existingPick);
      const pickSnapshots = await resolvePickSnapshots(pick);
      const { items: planned, removedIds } = planItems(stored, inputsWithCatalog, withCosts, {
        lots: true,
        withholdingPicks: pickSnapshots,
        reapplyWithholding: input.reapplyWithholding === true,
      });
      // Legacy NULL line rates must not recompute stored WH to ₱0 on save.
      const preserved = preserveLegacyWithholdingOnSave(before, planned);
      if (!preserved.ok) throw new DocRuleError(preserved.message);
      const items = preserved.items;
      // Picks drive the internal breakdown (whole-total rates as own lines) unless any
      // line is an explicit staff override — then line rates own the money math.
      const hasLineOverride = items.some((i) => i.withholdingOverride);
      const usePicks = pickSnapshots.length > 0 && !hasLineOverride;
      const withholding = usePicks ? withholdingFromItems(items, pickSnapshots) : preserved.withholding;
      const moneyTotals = usePicks ? totalsData(items, pickSnapshots) : preserved.totals;
      // S-78: re-saving an edit at ₱0 is blocked, same as a new ₱0 quote.
      if (!quoteTotalIsPositive(moneyTotals.contractPrice)) throw new DocRuleError(QUOTE_ZERO_TOTAL_ERROR);

      if (removedIds.length) {
        await tx.quoteItem.updateMany({ where: { id: { in: removedIds }, quoteId: id }, data: { removedAt: new Date() } });
        await tx.quoteItemComponent.updateMany({ where: { quoteItemId: { in: removedIds }, removedAt: null }, data: { removedAt: new Date() } });
      }
      for (const item of items) {
        let itemId = item.id;
        if (itemId) await tx.quoteItem.update({ where: { id: itemId }, data: { ...itemData(item), isLot: item.isLot, itemId: item.itemId } });
        else {
          const created = await tx.quoteItem.create({ data: { ...itemData(item), isLot: item.isLot, itemId: item.itemId, quoteId: id } });
          itemId = created.id;
        }
        // Components are replaced wholesale per save (soft-remove + create),
        // matching how the editor always sends a lot's full make-up.
        await tx.quoteItemComponent.updateMany({ where: { quoteItemId: itemId, removedAt: null }, data: { removedAt: new Date() } });
        if (item.isLot && item.components.length) {
          await tx.quoteItemComponent.createMany({
            data: item.components.map((c, ci) => ({ ...componentData(c), sortOrder: ci + 1, quoteItemId: itemId! })),
          });
        }
      }
      const withholdingKeyOf = (rows: readonly WithholdingSnapshot[]) =>
        [...rows]
          .map((w) => `${w.code}:${w.rate}`)
          .sort()
          .join("|");
      const beforeItems = before.items
        .filter((i) => !i.removedAt)
        .map((i) => ({
          id: i.id,
          qty: money(i.qty),
          unitPrice: money(i.unitPrice),
          total: money(i.total),
          supplierUnitCost: money(i.supplierUnitCost),
          supplierTotal: money(i.supplierTotal),
          withholdingRate: i.withholdingRate != null ? Number(i.withholdingRate).toFixed(4) : null,
          withholdingAtc: i.withholdingAtc ?? null,
        }));
      const afterItems = items.map((i) => ({
        id: i.id,
        qty: i.qty,
        unitPrice: i.unitPrice,
        total: i.total,
        supplierUnitCost: i.supplierUnitCost,
        supplierTotal: i.supplierTotal,
        withholdingRate: i.withholdingRate,
        withholdingAtc: i.withholdingAtc,
      }));
      const moneyChanged = quoteMoneyFieldsChanged(
        {
          contractPrice: money(before.contractPrice),
          withholdingTotal: money(before.withholdingTotal),
          netReceived: money(before.netReceived),
          supplierCost: money(before.supplierCost),
          netMargin: money(before.netMargin),
          netMarginPct: money(before.netMarginPct),
          withholdingKey: withholdingKeyOf(snapshotList(before.withholding)),
          items: beforeItems,
        },
        {
          contractPrice: money(moneyTotals.contractPrice),
          withholdingTotal: money(moneyTotals.withholdingTotal),
          netReceived: money(moneyTotals.netReceived),
          supplierCost: money(moneyTotals.supplierCost),
          netMargin: money(moneyTotals.netMargin),
          netMarginPct: money(moneyTotals.netMarginPct),
          withholdingKey: withholdingKeyOf(Array.isArray(withholding) ? withholding : snapshotList(withholding)),
          items: afterItems,
        },
      );
      // Prompt model (F5): on a money change, re-evaluate the thresholds
      // under the quote's pinned settings. No reasons → NOT_REQUIRED;
      // reasons → any decided state falls back to PENDING (the old reset);
      // a quote already waiting keeps waiting. No money change → untouched.
      const pinnedSnap = (await getSettingsVersion(before.settingsVersionId)) ?? (await getSettingsSnapshot());
      const editReasons = approvalReasons(
        {
          contractPrice: moneyTotals.contractPrice,
          netMarginPct: moneyTotals.netMarginPct,
          supplierCostState: supplierCostStateFromSupplierTotals(items.map((i) => i.supplierTotal)),
        },
        pinnedSnap.settings.approval,
      );
      let approvalData: Partial<{
        approvalStatus: "PENDING" | "NOT_REQUIRED";
        approvedById: null;
        approvedAt: null;
        rejectedById: null;
        rejectedAt: null;
      }> = {};
      if (moneyChanged) {
        if (editReasons.length === 0) approvalData = { ...quoteApprovalClearData(), approvalStatus: "NOT_REQUIRED" as const };
        else if (before.approvalStatus !== "PENDING") approvalData = quoteApprovalClearData();
      }
      const approvalChanged = Object.keys(approvalData).length > 0;

      const after = await tx.quote.update({
        where: { id },
        data: {
          customerId: input.customerId,
          contactId: input.contactId,
          date: input.date,
          validUntil:
            input.validUntil ??
            (input.validForDays != null ? addDays(input.date, input.validForDays) : before.validUntil),
          terms: input.terms,
          notes: input.notes,
          internalNotes: input.internalNotes ?? null,
          deliveryNotes: input.deliveryNotes ?? null,
          warrantyNotes: input.warrantyNotes ?? null,
          leadTimeDays: input.leadTimeDays ?? null,
          subject: input.subject ?? null,
          buyerPoNo: input.buyerPoNo ?? null,
          withholding: withholding as unknown as Prisma.InputJsonValue,
          withholdingPick: pick === null ? Prisma.DbNull : (pick as unknown as Prisma.InputJsonValue),
          ...moneyTotals,
          ...approvalData,
          ...preparedByData,
          ...deliveryData,
          ...businessData,
          updatedById: actor.id,
        },
        include: { items: { where: { removedAt: null } } },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Quote",
        entityId: id,
        action: "update",
        before: {
          ...quoteAudit(before),
          ...(approvalChanged
            ? {
                approval:
                  before.approvalStatus === "REJECTED"
                    ? "rejected"
                    : before.approvalStatus === "APPROVED"
                      ? "approved"
                      : before.approvalStatus === "NOT_REQUIRED"
                        ? "not required"
                        : "pending",
              }
            : {}),
        },
        after: {
          ...quoteAudit(after),
          ...(approvalChanged
            ? { approval: approvalData.approvalStatus === "NOT_REQUIRED" ? "not required" : "cleared (edited after approval)" }
            : {}),
        },
      });
      return after;
    }, DOC_TX),
  );
  // Phase 3 P3-E (#64): a money edit that sends a decided quote BACK
  // to waiting pushes the approvals section (post-commit, never
  // throws). A quote that was already waiting does not push again.
  if (current.approvalStatus !== "PENDING" && updated.approvalStatus === "PENDING") {
    await notifyPushForSection("approvals").catch(() => {});
  }
  return updated;
}

// ---------------------------------------------------------------------------
// Status changes
// ---------------------------------------------------------------------------

/** Save explicit none ([]), then mark the draft as sent. Used by the submit confirm. */
export async function confirmNoneAndMarkQuoteSent(
  id: string,
  actor: DocActor,
  opts: { confirmedWarnings?: boolean } = {},
): Promise<QuoteWithItems> {
  assertCan(actor, "edit_data");
  return db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    // S-78: a ₱0 quote (e.g. one saved before this block existed) can't be sent.
    if (!quoteTotalIsPositive(money(before.contractPrice))) throw new DocRuleError(QUOTE_ZERO_TOTAL_ERROR);
    if (before.status !== "DRAFT") throw new DocRuleError("Only a draft quote can be marked as sent.");
    const override = await assertQuoteSendable(before, actor, opts);
    const after = await tx.quote.update({
      where: { id },
      data: {
        withholdingPick: [] as unknown as Prisma.InputJsonValue,
        status: "SENT",
        ...(override ? overrideApprovalData(actor) : {}),
        updatedById: actor.id,
      },
      include: { items: { where: { removedAt: null } } },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "update",
      before: { status: before.status, withholdingPick: parseWithholdingPick(before.withholdingPick) },
      after: {
        status: after.status,
        withholdingPick: [],
        ...(override ? { approvalOverride: override.join("; "), approval: "approved (confirmed at send)" } : {}),
      },
    });
    return after;
  }, DOC_TX);
}

async function setStatus(id: string, actor: DocActor, from: readonly Quote["status"][], to: Quote["status"], message: string, requireApproved = false, requirePositiveTotal = false, opts: { confirmedWarnings?: boolean } = {}) {
  assertCan(actor, "edit_data");
  return db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    // S-78: sending a ₱0 quote is blocked; other status moves (e.g. mark lost) are not.
    if (requirePositiveTotal && !quoteTotalIsPositive(money(before.contractPrice))) throw new DocRuleError(QUOTE_ZERO_TOTAL_ERROR);
    if (!from.includes(before.status)) throw new DocRuleError(message);
    const override = requireApproved ? await assertQuoteSendable(before, actor, opts) : null;
    const after = await tx.quote.update({
      where: { id },
      data: { status: to, ...(override ? overrideApprovalData(actor) : {}), updatedById: actor.id },
      include: { items: { where: { removedAt: null } } },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "update",
      before: { status: before.status },
      after: {
        status: after.status,
        ...(override ? { approvalOverride: override.join("; "), approval: "approved (confirmed at send)" } : {}),
      },
    });
    // Adoption item 13: LOST is a terminal quote state — close its reminders.
    if (to === "LOST") {
      await autoCloseReminders(tx, "QUOTE", id, "Auto-closed: quote marked as lost");
    }
    return after;
  });
}

export function markQuoteSent(id: string, actor: DocActor, opts: { confirmedWarnings?: boolean } = {}) {
  return setStatus(id, actor, ["DRAFT"], "SENT", "Only a draft quote can be marked as sent.", true, true, opts);
}

/** Approver/Admin: PENDING → APPROVED. A NOT_REQUIRED quote is a no-op:
 *  it already satisfies the approver's intent (the UI never offers Approve
 *  for one — canApproveWorkflow is PENDING-only). */
export async function approveQuote(id: string, actor: DocActor): Promise<QuoteWithItems> {
  assertCanApprove(actor);
  const after = await db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    if (before.status === "VOID") throw new DocRuleError("A void quote can't be approved.");
    if (before.approvalStatus === "APPROVED") throw new DocRuleError("This quote is already approved.");
    if (before.approvalStatus === "NOT_REQUIRED") return before;
    const now = new Date();
    const after = await tx.quote.update({
      where: { id },
      data: {
        approvalStatus: "APPROVED",
        approvedById: actor.id,
        approvedAt: now,
        rejectedById: null,
        rejectedAt: null,
        rejectReason: null,
        updatedById: actor.id,
      },
      include: { items: { where: { removedAt: null } } },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "update",
      before: { approvalStatus: before.approvalStatus },
      after: {
        approvalStatus: after.approvalStatus,
        approvedBy: "name" in actor && typeof actor.name === "string" ? actor.name : actor.id,
        approvedAt: now.toISOString(),
      },
    });
    return after;
  });
  // Adoption item 8: alert the team when an approval actually lands
  // (post-commit, never throws). The NOT_REQUIRED path above returns the
  // quote unchanged — no approval happened there, so no alert.
  if (after.approvalStatus === "APPROVED") {
    await notifyQuoteApproved(after.id, actor.id).catch(() => {});
  }
  return after;
}

/** Approver/Admin: PENDING (or re-review) → REJECTED. Reason required. */
export async function rejectQuote(id: string, reason: string, actor: DocActor): Promise<QuoteWithItems> {
  assertCanApprove(actor);
  const why = reason.trim();
  if (!why) throw new DocRuleError("Give a reason for rejecting this quote.", "reason");
  return db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    if (before.status === "VOID") throw new DocRuleError("A void quote can't be rejected.");
    if (before.approvalStatus === "REJECTED") throw new DocRuleError("This quote is already rejected.");
    if (before.approvalStatus === "APPROVED") throw new DocRuleError("This quote is already approved. Edit prices to send it back for approval first.");
    if (before.approvalStatus === "NOT_REQUIRED") throw new DocRuleError("This quote doesn't need approval — there is nothing to reject.");
    const now = new Date();
    const after = await tx.quote.update({
      where: { id },
      data: {
        approvalStatus: "REJECTED",
        rejectedById: actor.id,
        rejectedAt: now,
        rejectReason: why,
        approvedById: null,
        approvedAt: null,
        updatedById: actor.id,
      },
      include: { items: { where: { removedAt: null } } },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "update",
      before: { approvalStatus: before.approvalStatus },
      after: {
        approvalStatus: after.approvalStatus,
        rejectedBy: "name" in actor && typeof actor.name === "string" ? actor.name : actor.id,
        rejectReason: why,
        rejectedAt: now.toISOString(),
      },
    });
    return after;
  });
}

export function markQuoteLost(id: string, actor: DocActor) {
  return setStatus(id, actor, ["DRAFT", "SENT"], "LOST", "Only a draft or sent quote can be marked as lost.");
}

/**
 * Point a draft quote at the latest SettingsVersion so its print letterhead
 * picks up current company details. Sent / WON / LOST / VOID stay frozen.
 */
export async function refreshQuoteCompanyDetails(id: string, actor: DocActor): Promise<QuoteWithItems> {
  assertCan(actor, "edit_data");
  const snap = await getSettingsSnapshot();
  return db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    if (!quoteCanRefreshCompanyDetails(before.status)) {
      throw new DocRuleError("Only draft (unsent) quotes can refresh company details from settings.");
    }
    if (before.settingsVersionId === snap.versionId) {
      return before;
    }
    const after = await tx.quote.update({
      where: { id },
      data: { settingsVersionId: snap.versionId, updatedById: actor.id },
      include: { items: { where: { removedAt: null } } },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "update",
      before: { settingsVersionId: before.settingsVersionId },
      after: { settingsVersionId: after.settingsVersionId },
    });
    return after;
  });
}

export async function voidQuote(id: string, reason: string, actor: DocActor) {
  assertCanVoid(actor);
  const parsedReason = voidReasonSchema.safeParse(reason);
  if (!parsedReason.success) {
    throw new DocRuleError(parsedReason.error.issues[0]?.message ?? "A reason is required.", "reason");
  }
  const why = parsedReason.data;
  return db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    if (before.status === "VOID") throw new DocRuleError("This quote is already void.");
    const activeSo = await tx.salesOrder.findFirst({ where: { quoteId: id, status: "OPEN" } });
    if (activeSo) throw new DocRuleError("Void the sales order first.");
    const now = new Date();
    const after = await tx.quote.update({
      where: { id },
      data: { status: "VOID", voidedAt: now, voidReason: why, updatedById: actor.id },
      include: { items: { where: { removedAt: null } } },
    });
    await autoCloseReminders(tx, "QUOTE", id, "Auto-closed: quote voided");
    await tx.documentVoid.create({
      data: {
        docType: "QUOTE",
        docNumber: before.number,
        docId: id,
        reason: why,
        snapshot: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue,
        voidedById: actor.id,
        voidedAt: now,
      },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "void",
      before: { status: before.status },
      after: { status: after.status, voidReason: after.voidReason },
    });
    return after;
  });
}

// ---------------------------------------------------------------------------
// Convert to sales order
// ---------------------------------------------------------------------------

/**
 * Draft/Sent quote → Won, plus a new sales order (own SO number) copying the
 * header, items (with costs), withholding snapshot and settings version. One
 * transaction: if anything fails, neither the SO nor its number exists.
 */
/** Audit (2026-11-05): record customer acceptance on a quote. The
 * acceptance (date, name, how) is the evidence conversion to SO checks
 * when there is no signed conforme file and no buyer PO number. */
export async function recordQuoteAcceptance(id: string, input: AcceptanceInput, actor: DocActor): Promise<QuoteWithItems> {
  assertCan(actor, "edit_data");
  return db.$transaction(async (tx) => {
    const before = await lockQuote(tx, id);
    if (before.status === "VOID") throw new DocRuleError("A void quote can't record acceptance.");
    if (before.status === "WON" || before.status === "LOST") throw new DocRuleError("This quote is already closed.");
    const after = await tx.quote.update({
      where: { id },
      data: {
        acceptedAt: input.acceptedAt,
        acceptedBy: input.acceptedBy,
        acceptedVia: input.acceptedVia,
        updatedById: actor.id,
      },
      include: { items: { where: { removedAt: null } } },
    });
    await writeAudit(tx, {
      userId: actor.id,
      entityType: "Quote",
      entityId: id,
      action: "update",
      before: { acceptedAt: before.acceptedAt?.toISOString() ?? null },
      after: {
        acceptedAt: input.acceptedAt.toISOString(),
        acceptedBy: input.acceptedBy,
        acceptedVia: input.acceptedVia,
      },
    });
    return after;
  });
}

export async function convertQuoteToSalesOrder(id: string, input: ConvertInput, actor: DocActor, opts: { date?: Date; confirmedWarnings?: boolean } = {}) {
  assertCan(actor, "edit_data");
  const snap = await getSettingsSnapshot();
  const date = opts.date ?? manilaToday();
  const year = date.getUTCFullYear();
  const format = snap.settings.numbering.salesOrder;
  await ensureSeries(db, "SALES_ORDER", year, format);

  // Q16 S-95: order text AFTER the SO transaction commits, never inside it,
  // so a text failure can never roll back the order.
  const so = await withTxRetry(() =>
    db.$transaction(async (tx) => {
      const quote = await lockQuote(tx, id);
      if (quote.status === "VOID") throw new DocRuleError("A void quote can't be converted.");
      if (quote.status !== "DRAFT" && quote.status !== "SENT") {
        throw new DocRuleError("Only a draft or sent quote can be converted to a sales order.");
      }
      // F13 (Mac run Block 4, S13): revisions are separate rows in one
      // chain, and converting sets only THIS row to WON — a sibling
      // revision stayed convertible, so one deal could produce two SOs.
      // Refuse when any other revision of the same deal already won
      // (WON is set only by conversion; voiding the SO reverts it, so a
      // legitimate re-convert after a void still works).
      const chainRootId = quote.revisionChainId ?? quote.id;
      const chainWon = await tx.quote.findFirst({
        where: {
          id: { not: quote.id },
          OR: [{ id: chainRootId }, { revisionChainId: chainRootId }],
          status: "WON",
        },
        select: { number: true },
      });
      if (chainWon) {
        throw new DocRuleError(
          `This deal was already converted from ${chainWon.number}. Only one revision of a quote can become a sales order.`,
        );
      }
      const override = await assertQuoteSendable(quote, actor, opts);
      await assertPeriodOpen(tx, date);
      await tx.customer.findUniqueOrThrow({ where: { id: quote.customerId } });
      if (!input.deliveryAddressId) {
        throw new DocRuleError("Pick a delivery address from the customer's saved addresses.", "deliveryAddressId");
      }
      const address = await tx.address.findFirst({
        where: { id: input.deliveryAddressId, customerId: quote.customerId, archivedAt: null },
      });
      if (!address) {
        throw new DocRuleError("That delivery address doesn't belong to this customer.", "deliveryAddressId");
      }
      const deliveryAddress = formatAddress(address, { multiline: true });
      // Audit (2026-11-05): conversion needs customer-acceptance evidence —
      // a signed conforme file, a buyer PO number, or a recorded acceptance.
      // Without this the conforme upload is process theatre: nothing ever
      // checked it. Checked after the address so address errors still read
      // as address errors.
      const hasBuyerPo = Boolean(input.buyerPoNo?.trim());
      const hasRecordedAcceptance = quote.acceptedAt !== null;
      const conformeCount = await tx.documentAttachment.count({
        where: { quoteId: quote.id, archivedAt: null },
      });
      if (!hasBuyerPo && !hasRecordedAcceptance && conformeCount === 0) {
        throw new DocRuleError(
          "Record customer acceptance first — upload a signed conforme, enter the buyer PO number, or record how the customer accepted.",
          "buyerPoNo",
        );
      }
      const number = await allocateDocNumber(tx, "SALES_ORDER", year, format);
      const trackingRef = await generateUniqueTrackingRef(async (ref) => !!(await tx.salesOrder.findUnique({ where: { trackingRef: ref }, select: { id: true } })));
      const so = await tx.salesOrder.create({
        data: {
          number,
          trackingRef,
          quoteId: quote.id,
          businessId: quote.businessId,
          customerId: quote.customerId,
          contactId: quote.contactId,
          date,
          buyerPoNo: input.buyerPoNo,
          buyerPoDate: input.buyerPoDate ?? null,
          // Snapshot of the text: later address edits don't change the SO.
          deliveryAddress,
          terms: quote.terms,
          notes: quote.notes,
          settingsVersionId: quote.settingsVersionId,
          withholding: quote.withholding as Prisma.InputJsonValue,
          contractPrice: quote.contractPrice,
          withholdingTotal: quote.withholdingTotal,
          netReceived: quote.netReceived,
          supplierCost: quote.supplierCost,
          netMargin: quote.netMargin,
          netMarginPct: quote.netMarginPct,
          createdById: actor.id,
          updatedById: actor.id,
          items: {
            create: [...quote.items]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((i) => ({
                sortOrder: i.sortOrder,
                // Part A: remember which quote line this SO line came from,
                // for the "Changed vs quote" markers. Display only.
                quoteItemId: i.id,
                description: i.description,
                kind: i.kind,
                qty: i.qty,
                unit: i.unit,
                supplierId: i.supplierId,
                supplierUnitCost: i.supplierUnitCost,
                unitPrice: i.unitPrice,
                total: i.total,
                supplierTotal: i.supplierTotal,
                margin: i.margin,
                // Lot lines carry their internal make-up to the SO; Create
                // POs will buy the components, never the lot line itself.
                isLot: i.isLot,
                components: i.isLot
                  ? {
                      create: [...(i.components ?? [])]
                        .sort((a, b) => a.sortOrder - b.sortOrder)
                        .map((c, ci) => ({
                          sortOrder: ci + 1,
                          itemId: c.itemId,
                          description: c.description,
                          qty: c.qty,
                          unit: c.unit,
                          supplierId: c.supplierId,
                          unitCost: c.unitCost,
                        })),
                    }
                  : undefined,
                // Copy line rates and ATCs exactly — never re-derive from the customer.
                withholdingRate: i.withholdingRate,
                withholdingAtc: i.withholdingAtc,
                withholdingOverride: i.withholdingOverride,
              })),
          },
        },
        include: { items: true },
      });
      await tx.quote.update({
        where: { id },
        data: { status: "WON", ...(override ? overrideApprovalData(actor) : {}), updatedById: actor.id },
      });
      await autoCloseReminders(tx, "QUOTE", id, "Auto-closed: quote converted to a sales order");
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Quote",
        entityId: id,
        action: "update",
        before: { status: quote.status },
        after: {
          status: "WON",
          salesOrder: so.number,
          ...(override ? { approvalOverride: override.join("; "), approval: "approved (confirmed at convert)" } : {}),
        },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "SalesOrder",
        entityId: so.id,
        action: "create",
        after: { number: so.number, fromQuote: quote.number, buyerPoNo: so.buyerPoNo, buyerPoDate: ymd(so.buyerPoDate), deliveryAddress: so.deliveryAddress, contractPrice: money(so.contractPrice) },
      });
      return so;
    }, DOC_TX),
  );
  await notifyOrderConfirmed(so.id, actor.id);
  // Adoption item 8: email alert for the team (post-commit, never throws).
  await notifySalesOrderConfirmed(so.id, actor.id).catch(() => {});
  return so;
}

// ---------------------------------------------------------------------------
// Email draft (never sends)
// ---------------------------------------------------------------------------

export type EmailDraft = { to: string | null; toName: string | null; subject: string; body: string };

export async function buildQuoteEmailDraft(id: string, actor: DocActor, opts: { confirmedWarnings?: boolean } = {}): Promise<EmailDraft> {
  assertCan(actor, "edit_data");
  const quote = await db.quote.findUnique({
    where: { id },
    include: { customer: { include: { contacts: true } }, contact: true, items: { where: { removedAt: null } } },
  });
  if (!quote) throw new DocRuleError("Quote not found.");
  if (quote.status === "VOID") throw new DocRuleError("A void quote can't be emailed.");
  // A draft is only a draft — the gate still applies, but a confirmed
  // override here writes nothing (no approval state changes until send).
  await assertQuoteSendable(quote, actor, opts);
  const snap = await getSettingsSnapshot();
  const main = quote.customer.contacts.find((c) => c.isMain && c.active);
  const contact = quote.contact?.email ? quote.contact : main;
  const company = snap.settings.company.name;
  const greeting = contact?.name ? `Dear ${contact.name},` : "Good day,";
  const total = Number(quote.contractPrice).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const draft: EmailDraft = {
    to: contact?.email ?? null,
    toName: contact?.name ?? null,
    subject: `Quotation ${quote.number}`,
    body: [
      greeting,
      "",
      `Please find attached our quotation ${quote.number} for ${quote.customer.name}, with a total contract price of PHP ${total}.`,
      `It is valid until ${ymd(quote.validUntil)}.${quote.terms ? ` Terms: ${quote.terms}.` : ""}`,
      "",
      "[Attachment: save the quotation as PDF from Actions → Print / Save PDF and attach it before sending.]",
      "",
      "Thank you, and please let us know if you have any questions.",
      "",
      company,
    ].join("\n"),
  };
  await writeAudit(db, {
    userId: actor.id,
    entityType: "Quote",
    entityId: id,
    action: "email_draft",
    after: { to: draft.to, subject: draft.subject },
    diff: false,
  });
  return draft;
}
