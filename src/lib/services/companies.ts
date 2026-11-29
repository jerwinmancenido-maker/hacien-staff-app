// Customers and suppliers: create, update, mark inactive / active. Never deleted.

import { Prisma, type WithholdingType, type SupplierTaxType } from "@prisma/client";
import { settleApiWrite } from "../api/context";
import { db, isUniqueViolation } from "../db";
import { writeAudit } from "../audit";
import { extractLast4, isMaskedBankAccountNumber, maskBankAccountNumber, resolveBankAccountNumber } from "../bank-mask";
import { requireMatchingUpdatedAt, STALE_EDIT_MESSAGE_CUSTOMER } from "../documents/common";
import { ForbiddenError } from "../permissions";
import { getSettingsSnapshot } from "../settings";
import type { CustomerInput, SupplierInput } from "../validation/companies";
import { isNameLikeQuery, rankNameSuggestions } from "../search/suggest-customers";
import { duplicateConfirmNote, type NameMatch } from "../duplicates";
import { listWithholdingRates } from "./withholding";

export class CompanyRuleError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

export type CustomerFilter = {
  q?: string;
  /** S-58: false = the search matches names only, never TINs. */
  matchTin?: boolean;
  withholding?: WithholdingType;
  /** Customers whose saved pick is still null (not set). Distinct from type NONE / pick []. */
  withholdingPick?: "NOT_SET";
  showInactive?: boolean;
  onlyIds?: string[];
  /** Page window for /api/v1. The staff UI omits these and loads the filtered list. */
  skip?: number;
  take?: number;
};

/** The default billing / office address, for list rows. */
const mainAddress = {
  addresses: { where: { archivedAt: null, isDefault: true, kind: { in: ["BILLING", "OFFICE"] } }, orderBy: { kind: "asc" }, take: 1 },
} satisfies Prisma.CustomerInclude;

export function listCustomers(f: CustomerFilter) {
  const q = f.q?.trim();
  // L25 Fix A: a digit-like query (at least 4 digits) also matches contact
  // phone numbers, so a contact's number finds its customer. The digit gate
  // keeps the contacts join out of plain name searches and stops a 1–2 digit
  // query from matching half the phone book. Archived / inactive contacts do
  // not match: a removed contact's old number stops finding the customer.
  const phoneClause: Prisma.ContactWhereInput | null =
    q && q.replace(/\D/g, "").length >= 4
      ? { phone: { contains: q }, active: true, archivedAt: null }
      : null;
  return db.customer.findMany({
    where: {
      ...(f.onlyIds ? { id: { in: f.onlyIds } } : {}),
      ...(f.showInactive ? {} : { active: true }),
      ...(f.withholding ? { withholdingType: f.withholding } : {}),
      // JSON null only — empty [] (explicit none) and picked codes do not match.
      ...(f.withholdingPick === "NOT_SET" ? { defaultWithholding: { equals: Prisma.DbNull } } : {}),
      ...(q
        ? {
            OR: [
              ...(f.matchTin === false
                ? [{ name: { contains: q } }]
                : [{ name: { contains: q } }, { tin: { contains: q.replace(/\s+/g, "") } }]),
              ...(phoneClause ? [{ contacts: { some: phoneClause } }] : []),
            ],
          }
        : {}),
    },
    include: {
      ...mainAddress,
      // Only when the phone clause fired: the matching contact rides along so
      // /search can show WHY the customer matched (see the customers group
      // there). No contact include — and no join cost — on any other query.
      ...(phoneClause
        ? { contacts: { where: phoneClause, select: { name: true, phone: true }, take: 1 } }
        : {}),
    },
    orderBy: { name: "asc" },
    ...(f.skip != null ? { skip: f.skip } : {}),
    ...(f.take != null ? { take: f.take } : {}),
  });
}

/** Hard cap on the candidate scan for name suggestions, so the bound is structural. */
const SUGGESTION_CANDIDATE_CAP = 5000;

/**
 * L25 Fix B: "Did you mean" suggestions for a misspelled customer name.
 * Fallback only — callers invoke this ONLY when the exact search came back
 * empty, and the hits render as labelled suggestion links, never as results.
 * The ranking itself lives in the pure, unit-tested
 * src/lib/search/suggest-customers.ts.
 */
export async function suggestCustomersByName(q: string): Promise<{ id: string; name: string }[]> {
  if (!isNameLikeQuery(q)) return [];
  const rows = await db.customer.findMany({
    where: { active: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: SUGGESTION_CANDIDATE_CAP,
  });
  return rankNameSuggestions(q, rows);
}

/**
 * Finding 1365 (fix plan F-7): the same "Did you mean" fallback for
 * supplier names — the shared engine, the same fallback-only rules
 * (callers invoke ONLY on an empty exact search; labelled links, never
 * results). Before this, supplier search had no spelling tolerance at
 * all while customer search did.
 */
export async function suggestSuppliersByName(q: string): Promise<{ id: string; name: string }[]> {
  if (!isNameLikeQuery(q)) return [];
  const rows = await db.supplier.findMany({
    where: { active: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: SUGGESTION_CANDIDATE_CAP,
  });
  return rankNameSuggestions(q, rows);
}

export function getCustomer(id: string) {
  return db.customer.findUnique({
    where: { id },
    include: { contacts: { orderBy: [{ active: "desc" }, { isMain: "desc" }, { name: "asc" }] } },
  });
}

/**
 * Terms list and withholding codes for a customer save. Shared by the staff
 * form and /api/v1 so both follow the same rules: a blank existing term may
 * stay blank, and a term already on the record stays valid if it leaves Settings.
 */
export async function loadCustomerWriteOptions(id: string | null): Promise<{
  allowedTerms: string[];
  activeCodes: string[];
  termsRequired: boolean;
}> {
  const { settings } = await getSettingsSnapshot();
  const activeCodes = (await listWithholdingRates(undefined, { activeOnly: true })).map((r) => r.code);
  let allowedTerms = [...settings.lists.paymentTerms];
  let termsRequired = true;
  if (id) {
    const existing = await getCustomer(id);
    const current = existing?.defaultTerms?.trim() ?? "";
    if (current && !allowedTerms.includes(current)) allowedTerms = [...allowedTerms, current];
    if (!current) termsRequired = false;
  }
  return { allowedTerms, activeCodes, termsRequired };
}

type TinOwnerLookup = (args: { where: Prisma.CustomerWhereInput & Prisma.SupplierWhereInput }) => Promise<{ name: string } | null>;

/** TINs are unique among customers and, separately, among suppliers. Throws a friendly error naming the owner. */
async function assertTinFree(find: TinOwnerLookup, tin: string | null, exceptId: string | null) {
  if (!tin) return;
  const other = await find({ where: { tin, ...(exceptId ? { NOT: { id: exceptId } } : {}) } });
  if (other) throw new CompanyRuleError(`This TIN belongs to ${other.name}.`, "tin");
}

const customerTinOwner: TinOwnerLookup = (args) => db.customer.findFirst(args);

/** Exact-name lookup for the duplicate-name soft warning on customer create
 * (plain equality — MySQL's ci collation matches the name case-insensitively). */
export function findCustomerWithName(name: string) {
  return db.customer.findFirst({
    where: { name: { equals: name.trim() } },
    select: { id: true, name: true, active: true },
  });
}
const supplierTinOwner: TinOwnerLookup = (args) => db.supplier.findFirst(args);

/** Prisma JSON columns reject plain `null`; use DbNull for "not set". */
function defaultWithholdingData(
  pick: CustomerInput["defaultWithholding"],
): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (pick === undefined) return undefined;
  if (pick === null) return Prisma.DbNull;
  return pick;
}

function withholdingPickEqual(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => {
    if (v == null) return null;
    if (!Array.isArray(v)) return null;
    return [...v].filter((x): x is string => typeof x === "string").sort().join("\0");
  };
  return norm(a) === norm(b);
}

export type CustomerSaveActor = { id: string; isAdmin?: boolean };

export async function saveCustomer(
  id: string | null,
  input: CustomerInput,
  actor: CustomerSaveActor | string,
  opts?: { duplicateNameWarningConfirmed?: readonly NameMatch[] | null },
) {
  const actorId = typeof actor === "string" ? actor : actor.id;
  // Fail closed: string actor id alone is not Admin (callers must pass isAdmin).
  const isAdmin = typeof actor === "string" ? false : !!actor.isAdmin;
  await assertTinFree(customerTinOwner, input.tin, id);
  const data = {
    name: input.name,
    tin: input.tin,
    withholdingType: input.withholdingType,
    defaultWithholding: defaultWithholdingData(input.defaultWithholding),
    defaultTerms: input.defaultTerms,
    creditLimit: input.creditLimit,
    notes: input.notes,
    isIndividual: input.isIndividual ?? false,
    orderTextUpdates: input.orderTextUpdates ?? true,
  };
  try {
    return await db.$transaction(async (tx) => {
      if (!id) {
        // Finding 1364: when the entry point's near-duplicate warning was
        // confirmed, the matches are recorded on this create audit row.
        // (The warn-and-confirm check itself lives at the entry points —
        // actions / API — on the shared matcher in lib/duplicates.)
        const created = await tx.customer.create({ data });
        const dupeNote = duplicateConfirmNote(opts?.duplicateNameWarningConfirmed ?? []);
        await writeAudit(tx, {
          userId: actorId,
          entityType: "Customer",
          entityId: created.id,
          action: "create",
          after: dupeNote ? { ...created, duplicateNameWarningConfirmed: dupeNote } : created,
        });
        await settleApiWrite(tx, created);
        return created;
      }
      const before = await tx.customer.findUniqueOrThrow({ where: { id } });
      // F21: stale-edit guard — only when the editor sent its loaded
      // token (API/test callers without one keep last-writer-wins).
      if (input.updatedAt) requireMatchingUpdatedAt(before.updatedAt, input.updatedAt, STALE_EDIT_MESSAGE_CUSTOMER);
      const typeChanged = before.withholdingType !== input.withholdingType;
      const pickChanged = !withholdingPickEqual(before.defaultWithholding, input.defaultWithholding);
      // S-19: changing an existing customer's withholding is Admin only (fail closed).
      if ((typeChanged || pickChanged) && !isAdmin) {
        throw new CompanyRuleError("Only an Admin can change an existing customer's withholding.", "defaultWithholding");
      }
      const after = await tx.customer.update({ where: { id }, data });
      await writeAudit(tx, { userId: actorId, entityType: "Customer", entityId: id, action: "update", before, after });
      await settleApiWrite(tx, after);
      return after;
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      await assertTinFree(customerTinOwner, input.tin, id); // re-throws with the owner's name
    }
    throw e;
  }
}

export async function setCustomerActive(id: string, active: boolean, actorId: string) {
  return db.$transaction(async (tx) => {
    const before = await tx.customer.findUniqueOrThrow({ where: { id } });
    if (before.active === active) return before;
    const after = await tx.customer.update({ where: { id }, data: { active, archivedAt: active ? null : new Date() } });
    await writeAudit(tx, { userId: actorId, entityType: "Customer", entityId: id, action: active ? "restore" : "archive", before, after });
    return after;
  });
}

/** Duplicate customer: copy created with name + " (copy)", TIN blank, same addresses copied. */
export async function duplicateCustomer(id: string, actor: CustomerSaveActor | string) {
  const actorId = typeof actor === "string" ? actor : actor.id;
  return db.$transaction(async (tx) => {
    const original = await tx.customer.findUniqueOrThrow({
      where: { id },
      include: { addresses: { where: { archivedAt: null } } },
    });
    const suffix = " (copy)";
    // Name is VARCHAR(191). Keep the suffix so a long name still duplicates.
    const copyName = `${original.name.slice(0, 191 - suffix.length)}${suffix}`;
    const created = await tx.customer.create({
      data: {
        name: copyName,
        tin: null,
        withholdingType: original.withholdingType,
        defaultWithholding: original.defaultWithholding ?? Prisma.DbNull,
        defaultTerms: original.defaultTerms,
        isIndividual: original.isIndividual,
        notes: original.notes,
      },
    });
    await writeAudit(tx, {
      userId: actorId,
      entityType: "Customer",
      entityId: created.id,
      action: "create",
      after: { ...created, duplicatedFrom: original.id },
    });

    for (const a of original.addresses) {
      const addr = await tx.address.create({
        data: {
          customerId: created.id,
          kind: a.kind,
          label: a.label,
          street: a.street,
          barangay: a.barangay,
          cityMunicipality: a.cityMunicipality,
          province: a.province,
          zip: a.zip,
          isDefault: a.isDefault,
          needsReview: a.needsReview,
        },
      });
      await writeAudit(tx, {
        userId: actorId,
        entityType: "Address",
        entityId: addr.id,
        action: "create",
        after: addr,
      });
    }

    return tx.customer.findUniqueOrThrow({
      where: { id: created.id },
      include: { addresses: true },
    });
  });
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export type SupplierFilter = {
  q?: string;
  matchTin?: boolean;
  taxType?: SupplierTaxType;
  showInactive?: boolean;
  onlyIds?: string[];
  /** Optional cap (e.g. top search). Staff list omits this and loads the filtered set. */
  take?: number;
};

export function listSuppliers(f: SupplierFilter) {
  const q = f.q?.trim();
  return db.supplier.findMany({
    where: {
      ...(f.onlyIds ? { id: { in: f.onlyIds } } : {}),
      ...(f.showInactive ? {} : { active: true }),
      ...(f.taxType ? { taxType: f.taxType } : {}),
      ...(q
        ? {
            OR:
              f.matchTin === false
                ? [{ name: { contains: q } }]
                : [{ name: { contains: q } }, { tin: { contains: q.replace(/\s+/g, "") } }],
          }
        : {}),
    },
    include: mainAddress,
    orderBy: { name: "asc" },
    ...(f.take != null ? { take: f.take } : {}),
  });
}

export function getSupplier(id: string) {
  return db.supplier.findUnique({
    where: { id },
    include: { contacts: { orderBy: [{ active: "desc" }, { isMain: "desc" }, { name: "asc" }] } },
  });
}

export type SupplierSaveActor = { id: string; isAdmin?: boolean };

export async function saveSupplier(
  id: string | null,
  input: SupplierInput,
  actor: SupplierSaveActor | string,
  opts?: { duplicateNameWarningConfirmed?: readonly NameMatch[] | null },
) {
  const actorId = typeof actor === "string" ? actor : actor.id;
  const isAdmin = typeof actor === "string" ? false : !!actor.isAdmin;
  await assertTinFree(supplierTinOwner, input.tin, id);
  try {
    return await db.$transaction(async (tx) => {
      if (!id) {
        if (!isAdmin && (input.bankName || input.bankAccountName || input.bankAccountNumber || input.bankBranch || input.bankNotes)) {
          throw new CompanyRuleError("Only an Admin can add or edit bank details.", "bankAccountNumber");
        }
        // Finding 1364: a confirmed near-duplicate warning is recorded on
        // the create audit row (check lives at the entry points).
        const created = await tx.supplier.create({
          data: { ...input, bankAccountNumber: resolveBankAccountNumber(input.bankAccountNumber, null) },
        });
        const dupeNote = duplicateConfirmNote(opts?.duplicateNameWarningConfirmed ?? []);
        const auditAfter = {
          ...created,
          bankAccountNumber: maskBankAccountNumber(created.bankAccountNumber),
          ...(dupeNote ? { duplicateNameWarningConfirmed: dupeNote } : {}),
        };
        await writeAudit(tx, { userId: actorId, entityType: "Supplier", entityId: created.id, action: "create", after: auditAfter });
        return created;
      }
      const before = await tx.supplier.findUniqueOrThrow({ where: { id } });
      const submittedNumber = input.bankAccountNumber;
      // A blank or masked display means "keep the stored number", not a change.
      const numberChanged =
        submittedNumber != null &&
        !isMaskedBankAccountNumber(submittedNumber) &&
        submittedNumber !== before.bankAccountNumber;
      const bankAltered =
        (input.bankName != null && input.bankName !== before.bankName) ||
        (input.bankAccountName != null && input.bankAccountName !== before.bankAccountName) ||
        numberChanged ||
        (input.bankBranch != null && input.bankBranch !== before.bankBranch) ||
        (input.bankNotes != null && input.bankNotes !== before.bankNotes);

      if (bankAltered && !isAdmin) {
        throw new CompanyRuleError("Only an Admin can add or edit bank details.", "bankAccountNumber");
      }

      const finalInput: SupplierInput = !isAdmin
        ? {
            ...input,
            bankName: before.bankName,
            bankAccountName: before.bankAccountName,
            bankAccountNumber: before.bankAccountNumber,
            bankBranch: before.bankBranch,
            bankNotes: before.bankNotes,
          }
        : {
            ...input,
            bankAccountNumber: resolveBankAccountNumber(submittedNumber, before.bankAccountNumber),
          };

      const after = await tx.supplier.update({ where: { id }, data: finalInput });
      const auditBefore = {
        ...before,
        bankAccountNumber: maskBankAccountNumber(before.bankAccountNumber),
      };
      const auditAfter = {
        ...after,
        bankAccountNumber: maskBankAccountNumber(after.bankAccountNumber),
      };
      await writeAudit(tx, { userId: actorId, entityType: "Supplier", entityId: id, action: "update", before: auditBefore, after: auditAfter });
      return after;
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      await assertTinFree(supplierTinOwner, input.tin, id); // re-throws with the owner's name
    }
    throw e;
  }
}

/**
 * Admin explicit action: returns the full number and writes an audit log entry
 * (who, when, supplier, "viewed bank number", last 4 only). NEVER logs the full number.
 */
export async function revealSupplierBankAccount(
  supplierId: string,
  actor: { id: string; isAdmin?: boolean; active?: boolean },
): Promise<string> {
  if (!actor || actor.active === false || !actor.isAdmin) {
    throw new ForbiddenError();
  }
  const supplier = await db.supplier.findUnique({ where: { id: supplierId } });
  if (!supplier) {
    throw new CompanyRuleError("Supplier not found.");
  }
  const last4 = extractLast4(supplier.bankAccountNumber);
  const masked = maskBankAccountNumber(supplier.bankAccountNumber);
  await writeAudit(db, {
    userId: actor.id,
    entityType: "Supplier",
    entityId: supplier.id,
    action: "download",
    after: {
      action: "viewed bank number",
      detail: "viewed bank number",
      last4,
      bankAccountNumber: masked,
    },
    diff: false,
  });
  return supplier.bankAccountNumber ?? "";
}

export async function setSupplierActive(id: string, active: boolean, actorId: string) {
  return db.$transaction(async (tx) => {
    const before = await tx.supplier.findUniqueOrThrow({ where: { id } });
    if (before.active === active) return before;
    const after = await tx.supplier.update({ where: { id }, data: { active, archivedAt: active ? null : new Date() } });
    await writeAudit(tx, { userId: actorId, entityType: "Supplier", entityId: id, action: active ? "restore" : "archive", before, after });
    return after;
  });
}
