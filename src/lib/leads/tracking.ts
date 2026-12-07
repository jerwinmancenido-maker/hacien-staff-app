// Website lead tracking reads (connect-direct plan §2.2, PR 3). Two public
// reads behind the leads:read scope, both deliberately PII-free: the track
// read returns the lead's own reference, its current status and when it was
// received — nothing else about the lead — and the timeline read returns
// event DATES only (no status names, no actor, no note text), projected
// from the LeadStatusEvent rows and nothing else.

import { db } from "../db";

/**
 * <PREFIX>-<year>-<serial>; serial width is the series padding (6 today).
 * The prefix is deliberately not pinned here: the lookup below is an exact
 * match on the unique Lead.number, so any issued reference stays trackable
 * even if a stored setting ever diverged from the pinned LEAD prefix.
 */
const REFERENCE_SHAPE = /^[A-Z0-9]+-\d{4}-\d+$/;

export function isLeadReference(value: string): boolean {
  return REFERENCE_SHAPE.test(value);
}

export interface LeadTracking {
  referenceNumber: string;
  status: string;
  receivedAt: string;
}

export async function getLeadTracking(referenceNumber: string): Promise<LeadTracking | null> {
  if (!isLeadReference(referenceNumber)) return null;
  const lead = await db.lead.findUnique({
    where: { number: referenceNumber },
    select: { number: true, status: true, createdAt: true },
  });
  if (!lead) return null;
  return { referenceNumber: lead.number, status: lead.status, receivedAt: lead.createdAt.toISOString() };
}

export interface LeadTimeline {
  events: Array<{ occurredAt: string }>;
}

/**
 * Timeline responses are bounded: the newest TIMELINE_EVENT_LIMIT events,
 * returned oldest-first. Below the limit the response is exactly the
 * lead's full event list; the bound exists so a long-lived lead's timeline
 * can never grow without limit (clarification replies will write an event
 * per reply when that slice lands).
 */
export const TIMELINE_EVENT_LIMIT = 1000;

export async function getLeadTimeline(referenceNumber: string): Promise<LeadTimeline | null> {
  if (!isLeadReference(referenceNumber)) return null;
  const lead = await db.lead.findUnique({
    where: { number: referenceNumber },
    select: { id: true },
  });
  if (!lead) return null;
  const rows = await db.leadStatusEvent.findMany({
    where: { leadId: lead.id },
    orderBy: { at: "desc" },
    take: TIMELINE_EVENT_LIMIT,
    select: { at: true },
  });
  return { events: rows.reverse().map((r) => ({ occurredAt: r.at.toISOString() })) };
}
