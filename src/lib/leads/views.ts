// Leads inbox read side (connect-direct plan §2.3, PR 4): list + detail
// views for the staff inbox. The detail view unpacks EVERY field the intake
// stored — the G2 lesson from the store plan: a field that is stored but
// never shown (TIN, business address, business type, position, buyer
// reference) is a field staff cannot work. TIN follows the app's existing
// rule: full on a canSeeTin-gated detail, masked otherwise.

import type { LeadStatus, LeadSubmissionType, Prisma } from "@prisma/client";
import { db } from "../db";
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

export async function listLeads(input: {
  status?: LeadStatus | null;
  type?: LeadSubmissionType | null;
  page?: number;
}) {
  const where: Prisma.LeadWhereInput = {};
  if (input.status) where.status = input.status;
  if (input.type) where.submissionType = input.type;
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
