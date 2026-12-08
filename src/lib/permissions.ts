// Role and permission rules. Pure functions (no DB) so they are easy to test.
// Every server page and action must call these; hiding buttons is not enough.

export type Role = "ADMIN" | "APPROVER" | "STAFF" | "VIEWER";

export const ROLES: readonly Role[] = ["ADMIN", "APPROVER", "STAFF", "VIEWER"];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Admin",
  APPROVER: "Approver",
  STAFF: "Staff",
  VIEWER: "Viewer",
};

export type Permission =
  | "view" // read master data
  | "edit_data" // create/update customers, suppliers, contacts
  | "approve" // approve quotes and supplier POs (S-18)
  | "record_billing" // create a billing and record a customer payment, including 2307 lines (S-20)
  | "manage_billing" // void billings & collections, update a billing, apply credit, mark 2307 received
  | "manage_payables" // record/void supplier payments, mark 2307 issued
  | "manage_cash" // cash accounts, expenses, transfers (Part 7a)
  | "view_books" // read-only Books registers / exports (Part 7b)
  | "manage_settings"
  | "manage_users"
  | "view_audit";

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  // Admins can approve POs too, so a small team isn't blocked when the only
  // approver is away. The last-approver guard still keeps one Approver role.
  // Admin + Approver may manage billing, payables and cash (Jerwin Oct 30, 2026).
  // view_books: Admin + Approver only (Part 7b).
  ADMIN: ["view", "edit_data", "approve", "record_billing", "manage_billing", "manage_payables", "manage_cash", "view_books", "manage_settings", "manage_users", "view_audit"],
  APPROVER: ["view", "edit_data", "approve", "record_billing", "manage_billing", "manage_payables", "manage_cash", "view_books"],
  STAFF: ["view", "edit_data", "record_billing"],
  VIEWER: ["view"],
};

/** The subset of a user record that permission checks need. */
export type RoleFlags = {
  isAdmin: boolean;
  isApprover: boolean;
  isStaff: boolean;
  isViewer: boolean;
};

export type PermissionUser = RoleFlags & {
  active: boolean;
  canSeeCosts: boolean;
};

export function rolesOf(user: RoleFlags): Role[] {
  const roles: Role[] = [];
  if (user.isAdmin) roles.push("ADMIN");
  if (user.isApprover) roles.push("APPROVER");
  if (user.isStaff) roles.push("STAFF");
  if (user.isViewer) roles.push("VIEWER");
  return roles;
}

export function roleFlags(roles: readonly Role[]): RoleFlags {
  return {
    isAdmin: roles.includes("ADMIN"),
    isApprover: roles.includes("APPROVER"),
    isStaff: roles.includes("STAFF"),
    isViewer: roles.includes("VIEWER"),
  };
}

export function roleLabel(user: RoleFlags): string {
  return rolesOf(user)
    .map((r) => ROLE_LABELS[r])
    .join(" · ");
}

/** Inactive users have no permissions at all. Permissions are the union of the user's roles. */
/** S-58: counterparty TINs are visible to staff who can edit data. View-only users never see them — not in lists, details, forms or prints. */
export function canSeeTin(user: PermissionUser | null | undefined): boolean {
  return can(user, "edit_data");
}

export function can(user: PermissionUser | null | undefined, permission: Permission): boolean {
  if (!user || !user.active) return false;
  return rolesOf(user).some((role) => ROLE_PERMISSIONS[role].includes(permission));
}

/**
 * Costs (supplier costs, margins) are only sent by the server to users with the
 * "Can see costs" flag. Independent of role: even an Admin needs the flag.
 */
export function canSeeCosts(user: PermissionUser | null | undefined): boolean {
  return !!user && user.active && user.canSeeCosts === true;
}

/**
 * Field names that count as cost data. Quote/SO views are built without these
 * for non-cost users (src/lib/quotes/views.ts); stripCosts() is the backstop
 * for anything else that may hold them (e.g. audit diffs).
 */
export const COST_FIELDS = [
  "cost",
  "unitCost",
  "supplierCost",
  "totalCost",
  "margin",
  "marginPct",
  "supplierId",
  "supplierName",
  "supplierUnitCost",
  "supplierTotal",
  "netMargin",
  "netMarginPct",
] as const;

/**
 * Remove cost fields (recursively) from data before it leaves the server, unless
 * the user may see costs. Use on every payload that can contain costs.
 */
export function stripCosts<T>(data: T, user: PermissionUser | null | undefined): T {
  if (canSeeCosts(user)) return data;
  return strip(data) as T;
}

/**
 * specSource (the store catalogue's committed-source code) is internal-only
 * data keyed on the edit_data permission (catalogue plan §3.7). Audit rows
 * store it faithfully; this data-level strip — the stripCosts pattern, in
 * the shared layer — removes it from any payload whose viewer lacks
 * edit_data, INCLUDING when no viewer is passed at all, so catalogue audit
 * data never travels through a rendering path that skips the strip.
 */
export function stripSpecSource<T>(data: T, user: PermissionUser | null | undefined): T {
  if (can(user, "edit_data")) return data;
  return stripSpecSourceValue(data) as T;
}

function stripSpecSourceValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSpecSourceValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "specSource") continue;
      out[k] = stripSpecSourceValue(v);
    }
    return out;
  }
  return value;
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if ((COST_FIELDS as readonly string[]).includes(k)) continue;
      out[k] = strip(v);
    }
    return out;
  }
  return value;
}

export class ForbiddenError extends Error {
  constructor() {
    super("You don't have permission to do that.");
    this.name = "ForbiddenError";
  }
}

/** Server-side check for services: throws ForbiddenError unless the user has the permission. */
export function assertCan(user: PermissionUser | null | undefined, permission: Permission): void {
  if (!can(user, permission)) throw new ForbiddenError();
}

// ---------------------------------------------------------------------------
// Approval checks (S-18). Keep separate so S-20 void/billing edits rebase cleanly.
// ---------------------------------------------------------------------------

/** Approver or Admin (active) may approve / reject quotes and POs. */
export function canApprove(user: PermissionUser | null | undefined): boolean {
  return can(user, "approve");
}

/** Throws ForbiddenError unless the user may approve documents. */
export function assertCanApprove(user: PermissionUser | null | undefined): void {
  assertCan(user, "approve");
}

// ---------------------------------------------------------------------------
// Void and purchase-order maintenance (S-20). Separate from S-18 approve.
// ---------------------------------------------------------------------------

/** Active Admin or Approver. Staff and Viewer cannot void. */
export function canVoid(user: PermissionUser | null | undefined): boolean {
  return !!user && user.active && (user.isAdmin || user.isApprover);
}

/** Throws ForbiddenError unless the user may void a quote, SO, PO, or receiving report. */
export function assertCanVoid(user: PermissionUser | null | undefined): void {
  if (!canVoid(user)) throw new ForbiddenError();
}

/**
 * Hard-delete of a draft or void document: active Admin only.
 * Inactive admins, Approver, Staff and Viewer are refused.
 */
export function canDeleteDocument(user: PermissionUser | null | undefined): boolean {
  return !!user && user.active && user.isAdmin === true;
}

/** Throws ForbiddenError unless the user may delete an eligible document. */
export function assertCanDeleteDocument(user: PermissionUser | null | undefined): void {
  if (!canDeleteDocument(user)) throw new ForbiddenError();
}

/** Create and edit of supplier POs: active Admin only. Approve stays assertCanApprove. */
export function assertCanMaintainPurchaseOrder(user: PermissionUser | null | undefined): void {
  if (!user || !user.active || !user.isAdmin) throw new ForbiddenError();
}

/** Release of an orphaned booklet serial claim (finding 1645): active Admin only. */
export function assertCanReleaseBookletClaim(user: PermissionUser | null | undefined): void {
  if (!user || !user.active || !user.isAdmin) throw new ForbiddenError();
}

/** Record supplier payments: active Admin only (Part 6). */
export function canMaintainSupplierPayment(user: PermissionUser | null | undefined): boolean {
  return !!user && user.active && user.isAdmin;
}

/** Throws ForbiddenError unless the user is an active Admin. */
export function assertCanMaintainSupplierPayment(user: PermissionUser | null | undefined): void {
  if (!canMaintainSupplierPayment(user)) throw new ForbiddenError();
}

/**
 * Staff-made billing or collection (not Admin, not Approver) waits for an Admin check.
 * Admin and Approver records are not flagged.
 */
export function staffNeedsAdminCheck(user: { isAdmin: boolean; isApprover: boolean } | null | undefined): boolean {
  return !!user && !user.isAdmin && !user.isApprover;
}

/** Only an active Admin may clear "Needs Admin review". */
export function assertCanMarkAdminCheck(user: PermissionUser | null | undefined): void {
  if (!user || !user.active || !user.isAdmin) throw new ForbiddenError();
}

/** Active Admin only may add/edit supplier bank details or view full numbers. */
export function canManageSupplierBank(user: PermissionUser | null | undefined): boolean {
  return !!user && user.active && user.isAdmin;
}

/** Throws ForbiddenError unless the user is an active Admin. */
export function assertCanManageSupplierBank(user: PermissionUser | null | undefined): void {
  if (!canManageSupplierBank(user)) throw new ForbiddenError();
}

export const assertCanViewFullSupplierBank = assertCanManageSupplierBank;


// ---------------------------------------------------------------------------
// Last Admin / last Approver guard
// ---------------------------------------------------------------------------

export type GuardUser = RoleFlags & { id: string; active: boolean };

/**
 * Check a change to one user (turn off or role change) against all users.
 * Returns an error message if the change would leave no active Admin or no
 * active Approver, otherwise null.
 */
export function lastRoleGuard(
  allUsers: readonly GuardUser[],
  targetId: string,
  next: { active: boolean } & RoleFlags,
): string | null {
  const after = allUsers.map((u) => (u.id === targetId ? { ...u, ...next } : u));
  const target = allUsers.find((u) => u.id === targetId);
  const turningOff = !!target && target.active && !next.active;

  const activeAdmins = after.filter((u) => u.active && u.isAdmin).length;
  const activeApprovers = after.filter((u) => u.active && u.isApprover).length;
  const hadAdmins = allUsers.some((u) => u.active && u.isAdmin);
  const hadApprovers = allUsers.some((u) => u.active && u.isApprover);

  if (hadApprovers && activeApprovers === 0) {
    return turningOff ? "Can't turn off the last approver." : "Can't remove the Approver role from the last approver.";
  }
  if (hadAdmins && activeAdmins === 0) {
    return turningOff ? "Can't turn off the last admin." : "Can't remove the Admin role from the last admin.";
  }
  return null;
}
