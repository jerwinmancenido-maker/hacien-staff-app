// Leads inbox services (connect-direct plan PR 4) against MySQL 8
// (TEST_DATABASE_URL): a staff status change writes the event + audit row
// in step with the status (the public tracking read reflects it), bulk
// changes write one event per lead, a viewer cannot change status, the
// list filters, and the detail's TIN follows the canSeeTin display rule.

import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { bulkChangeLeadStatus, changeLeadStatus } from "@/lib/leads/status";
import { getLeadTracking } from "@/lib/leads/tracking";
import { getLeadDetail, listLeads } from "@/lib/leads/views";
import { makeUser, tag } from "./fixtures";

async function seedLead(t: string, overrides: Record<string, unknown> = {}) {
  return db.lead.create({
    data: {
      number: `LEAD-2026-${String(100000 + randomBytes(2).readUInt16BE(0))}`,
      submissionType: "RFQ",
      name: `Inbox Person ${t}`,
      email: `inbox-${t}@example.com`,
      phone: "0917 555 1111",
      companyName: `Inbox Co ${t}`,
      tin: "010-555-444-00123",
      businessAddress: "1 Inbox St",
      message: "Please quote.",
      sourceSurface: "WEBSITE",
      antiSpamState: "ASSERTED_UNVERIFIED",
      payloadJson: {},
      dedupeKey: `inbox-${randomBytes(8).toString("hex")}`,
      ...overrides,
    },
  });
}

describe("leads inbox services", () => {
  it("a status change writes the event and the audit row, and the tracking read reflects it", async () => {
    if (!env.hasDb) return;
    const staff = await makeUser("staff");
    const lead = await seedLead(tag());
    await changeLeadStatus(lead.id, "IN_REVIEW", staff);
    const after = await db.lead.findUnique({ where: { id: lead.id } });
    expect(after?.status).toBe("IN_REVIEW");
    const events = await db.leadStatusEvent.findMany({ where: { leadId: lead.id }, orderBy: { at: "asc" } });
    expect(events.map((e) => e.status)).toEqual(["IN_REVIEW"]);
    expect(events[0]?.byUserId).toBe(staff.id);
    const audits = await db.auditLog.findMany({ where: { entityType: "Lead", entityId: lead.id } });
    expect(audits).toHaveLength(1);
    expect((audits[0]?.after as { status?: string }).status).toBe("IN_REVIEW");
    const tracking = await getLeadTracking(lead.number);
    expect(tracking?.status).toBe("IN_REVIEW");
  });

  it("refuses a no-op change to the same status", async () => {
    if (!env.hasDb) return;
    const staff = await makeUser("staff");
    const lead = await seedLead(tag());
    await expect(changeLeadStatus(lead.id, "RECEIVED", staff)).rejects.toThrow(/already/);
    expect(await db.leadStatusEvent.count({ where: { leadId: lead.id } })).toBe(0);
  });

  it("two staff changing a lead to the same status at once: one wins, one event", async () => {
    if (!env.hasDb) return;
    const staffA = await makeUser("staff");
    const staffB = await makeUser("staff");
    const lead = await seedLead(tag());
    const results = await Promise.allSettled([
      changeLeadStatus(lead.id, "QUOTED", staffA),
      changeLeadStatus(lead.id, "QUOTED", staffB),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await db.leadStatusEvent.count({ where: { leadId: lead.id, status: "QUOTED" } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityType: "Lead", entityId: lead.id } })).toBe(1);
    const after = await db.lead.findUnique({ where: { id: lead.id } });
    expect(after?.status).toBe("QUOTED");
  });

  it("a viewer cannot change a lead's status", async () => {
    if (!env.hasDb) return;
    const viewer = await makeUser("viewer");
    const lead = await seedLead(tag());
    await expect(changeLeadStatus(lead.id, "CLOSED", viewer)).rejects.toThrow();
    const after = await db.lead.findUnique({ where: { id: lead.id } });
    expect(after?.status).toBe("RECEIVED");
  });

  it("bulk change writes one event and one audit row per lead, and reports skips", async () => {
    if (!env.hasDb) return;
    const staff = await makeUser("staff");
    const a = await seedLead(tag());
    const b = await seedLead(tag());
    const already = await seedLead(tag(), { status: "CLOSED" });
    const result = await bulkChangeLeadStatus([a.id, b.id, already.id], "CLOSED", staff);
    expect(result.changed).toBe(2);
    expect(result.skipped).toEqual([already.id]);
    for (const lead of [a, b]) {
      expect(await db.leadStatusEvent.count({ where: { leadId: lead.id, status: "CLOSED" } })).toBe(1);
      expect(await db.auditLog.count({ where: { entityType: "Lead", entityId: lead.id } })).toBe(1);
    }
  });

  it("the list filters by status and by type, newest first", async () => {
    if (!env.hasDb) return;
    const t = tag();
    const rfq = await seedLead(t);
    const contact = await seedLead(tag(), { submissionType: "CONTACT", status: "QUOTED" });
    const byType = await listLeads({ type: "CONTACT", page: 1 });
    expect(byType.rows.some((r) => r.id === contact.id)).toBe(true);
    expect(byType.rows.some((r) => r.id === rfq.id)).toBe(false);
    const byStatus = await listLeads({ status: "QUOTED", page: 1 });
    expect(byStatus.rows.some((r) => r.id === contact.id)).toBe(true);
    expect(byStatus.rows.some((r) => r.id === rfq.id)).toBe(false);
    const all = await listLeads({ page: 1 });
    const idxContact = all.rows.findIndex((r) => r.id === contact.id);
    const idxRfq = all.rows.findIndex((r) => r.id === rfq.id);
    expect(idxContact).toBeGreaterThanOrEqual(0);
    expect(idxRfq).toBeGreaterThan(idxContact); // created later → newer → earlier row
  });

  it("the detail shows the TIN in full only when the caller may see TINs", async () => {
    if (!env.hasDb) return;
    const lead = await seedLead(tag());
    const shown = await getLeadDetail(lead.id, { showTin: true });
    expect(shown?.tinDisplay).toBe("010-555-444-00123");
    const masked = await getLeadDetail(lead.id, { showTin: false });
    expect(masked?.tinDisplay).not.toContain("010-555");
    expect(masked?.tinDisplay).toContain("0123");
  });
});

// Round-1 review follow-up (PR #518 findings): the bulk change dedupes
// and caps its id list and reports the overflow, and the list clamps an
// out-of-range page to the last page instead of an empty state.
describe("leads inbox — round-1 review follow-up", () => {
  it("bulk change dedupes ids, caps the batch at 100 and reports the overflow", async () => {
    if (!env.hasDb) return;
    const staff = await makeUser("staff");
    const a = await seedLead(tag());
    const b = await seedLead(tag());
    const c = await seedLead(tag());
    const fakes = Array.from({ length: 120 }, (_, i) => `missing-${i}-${tag()}`);
    // 123 unique ids (a listed twice): cap 100 -> 3 changed, 97 missing
    // skipped, 23 never attempted and reported as truncated.
    const result = await bulkChangeLeadStatus([a.id, a.id, b.id, c.id, ...fakes], "CLOSED", staff);
    expect(result.changed).toBe(3);
    expect(result.skipped).not.toContain(a.id);
    expect(result.truncated).toBe(23);
    // The duplicate id changed the lead exactly once.
    expect(
      await db.leadStatusEvent.count({ where: { leadId: a.id, status: "CLOSED" } }),
    ).toBe(1);
  });

  it("the list clamps an out-of-range page to the last page", async () => {
    if (!env.hasDb) return;
    await seedLead(tag());
    await seedLead(tag());
    const res = await listLeads({ page: 999 });
    expect(res.totalPages).toBeGreaterThanOrEqual(1);
    expect(res.page).toBe(res.totalPages);
    expect(res.rows.length).toBeGreaterThan(0);
  });
});

// LEAD-2026-000023 follow-up: the monitor's synthetic leads bury real
// inquiries. The hide-test filter keys on the probe's own markers — its
// dedicated user agent and mailbox, both stored in their own columns —
// never on the visitor-controlled display name.
describe("leads inbox — hide test leads", () => {
  it("excludes the monitor's leads by user agent and by mailbox, only when asked", async () => {
    if (!env.hasDb) return;
    const real = await seedLead(tag());
    const byAgent = await seedLead(tag(), { userAgent: "hacien-leads-monitor/1.0" });
    const byMailbox = await seedLead(tag(), { email: "leads-monitor@haciensolutions.com" });

    const all = await listLeads({ page: 1 });
    expect(all.rows.some((r) => r.id === real.id)).toBe(true);
    expect(all.rows.some((r) => r.id === byAgent.id)).toBe(true);
    expect(all.rows.some((r) => r.id === byMailbox.id)).toBe(true);

    const hidden = await listLeads({ page: 1, hideTest: true });
    expect(hidden.rows.some((r) => r.id === real.id)).toBe(true);
    expect(hidden.rows.some((r) => r.id === byAgent.id)).toBe(false);
    expect(hidden.rows.some((r) => r.id === byMailbox.id)).toBe(false);
  });
});
