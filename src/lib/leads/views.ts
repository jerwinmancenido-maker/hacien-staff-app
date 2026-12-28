// Leads inbox read side (connect-direct plan §2.3, PR 4): list + detail
// views for the staff inbox. The detail view unpacks EVERY field the intake
// stored — the G2 lesson from the store plan: a field that is stored but
// never shown (TIN, business address, business type, position, buyer
// reference) is a field staff cannot work. TIN follows the app's existing
// rule: full on a canSeeTin-gated detail, masked otherwise.

import type { LeadStatus, LeadSubmissionType, Prisma } from "@prisma/client";
import { db } from "../db";
import { formatDateTime } from "../format";
import { maskTin } from "../tin-mask";

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  RECEIVED: "Received",
  IN_REVIEW: "In review",
  NEEDS_CLARIFICATION: "Needs clarification",
  QUOTED: "Quoted",
  CLOSED: "Closed",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
  COMPLETED: "Completed",
};

export const LEAD_TYPE_LABELS: Record<LeadSubmissionType, string> = {
  RFQ: "RFQ",
  SUPPORT: "Support",
  CONTACT: "Contact",
};

export const LEAD_PAGE_SIZE = 25;

/**
 * agreementAcceptedAt is stored verbatim as the website sent it.
 * Render it in PHT (formatDateTime) ONLY when it is a full UTC ISO
 * stamp that survives a round-trip check — a lenient Date parse
 * normalises "2026-02-30" into March, and a wrong stamp presented as
 * fact is worse than the raw text. Anything else returns exactly as
 * stored: shown, never hidden, never invented.
 */
export function formatAgreementAcceptedAt(raw: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(raw)) return raw;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  if (d.toISOString().slice(0, 10) !== raw.slice(0, 10)) return raw;
  return formatDateTime(d);
}

/**
 * The daily leads monitor's synthetic submissions (audit-srv
 * leads-monitor.sh) carry two dedicated markers: the user agent
 * "hacien-leads-monitor/1.0" and the mailbox
 * leads-monitor@haciensolutions.com. Both land in their own Lead
 * columns at intake, so the "hide test leads" filter keys on those
 * columns — never on the display name, which is visitor-controlled.
 */
export const LEAD_MONITOR_EMAIL = "leads-monitor@haciensolutions.com";
export const LEAD_MONITOR_USER_AGENT_PREFIX = "hacien-leads-monitor/";

/** Where-fragment matching exactly the monitor's synthetic leads. */
export function monitorLeadWhere(): Prisma.LeadWhereInput {
  return {
    OR: [{ userAgent: { startsWith: LEAD_MONITOR_USER_AGENT_PREFIX } }, { email: LEAD_MONITOR_EMAIL }],
  };
}

/**
 * Where-fragment matching every lead EXCEPT the monitor's synthetic
 * ones. Written positively, NOT as NOT(monitorLeadWhere()), on purpose:
 * userAgent is nullable, and under SQL three-valued logic
 * NOT (userAgent LIKE … OR …) evaluates to NULL for a lead whose user
 * agent was never recorded — which silently drops exactly the ordinary
 * leads the toggle must keep (caught by the hide-test db test: a real
 * lead vanished from the hidden view). The email limb needs no such
 * guard: email is a non-null column with a "" default.
 */
export function nonMonitorLeadWhere(): Prisma.LeadWhereInput {
  return {
    AND: [
      {
        OR: [
          { userAgent: null },
          { userAgent: { not: { startsWith: LEAD_MONITOR_USER_AGENT_PREFIX } } },
        ],
      },
      { email: { not: LEAD_MONITOR_EMAIL } },
    ],
  };
}

export async function listLeads(input: {
  status?: LeadStatus | null;
  type?: LeadSubmissionType | null;
  page?: number;
  /** Explicit staff toggle: exclude the monitor's synthetic leads.
   *  Off by default — the default view hides nothing. */
  hideTest?: boolean;
}) {
  const where: Prisma.LeadWhereInput = {};
  if (input.status) where.status = input.status;
  if (input.type) where.submissionType = input.type;
  if (input.hideTest) where.AND = [nonMonitorLeadWhere()];
  const total = await db.lead.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / LEAD_PAGE_SIZE));
  // Clamp to the last page: a stale or hand-typed ?page=999 renders the
  // final page, not a misleading empty state.
  const page = Math.min(Math.max(1, Math.floor(input.page ?? 1) || 1), totalPages);
  const rows = await db.lead.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * LEAD_PAGE_SIZE,
      take: LEAD_PAGE_SIZE,
      select: {
        id: true,
        number: true,
        status: true,
        submissionType: true,
        name: true,
        companyName: true,
        sourceSurface: true,
        possibleDuplicate: true,
        messagePlaceholder: true,
        createdAt: true,
        matchedCustomer: { select: { name: true } },
      },
    });
  return {
    total,
    page,
    totalPages,
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      submissionType: r.submissionType,
      name: r.name,
      companyName: r.companyName,
      sourceSurface: r.sourceSurface,
      possibleDuplicate: r.possibleDuplicate,
      messagePlaceholder: r.messagePlaceholder,
      createdAt: r.createdAt,
      matchedCustomerName: r.matchedCustomer?.name ?? null,
    })),
  };
}

export async function getLeadDetail(id: string, opts: { showTin: boolean }) {
  const lead = await db.lead.findUnique({
    where: { id },
    include: {
      matchedCustomer: { select: { id: true, name: true } },
      matchedContact: { select: { id: true, name: true, email: true, phone: true } },
      statusEvents: { orderBy: { at: "asc" }, include: { byUser: { select: { name: true } } } },
    },
  });
  if (!lead) return null;
  return {
    ...lead,
    tinDisplay: lead.tin ? (opts.showTin ? lead.tin : maskTin(lead.tin)) : "",
    matchedCustomerName: lead.matchedCustomer?.name ?? null,
    matchedContactName: lead.matchedContact?.name ?? null,
    events: lead.statusEvents.map((e) => ({
      id: e.id,
      status: e.status,
      at: e.at,
      actorName: e.byUser?.name ?? null,
    })),
  };
}
