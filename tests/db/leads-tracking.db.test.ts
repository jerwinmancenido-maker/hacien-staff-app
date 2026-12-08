// Leads tracking reads (connect-direct plan PR 3) against MySQL 8
// (TEST_DATABASE_URL). Proves the §2.2 allowlist: the serialized bodies carry
// exactly the named keys and none of the lead's PII anywhere; every status
// round-trips; timeline dates come from LeadStatusEvent rows only.

import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  process.env.API_KEY_PEPPER = Buffer.from(bytes).toString("hex");
  return { hasDb: !!url };
});

import { POST as postLead } from "@/app/api/v1/gateway/submissions/route";
import { GET as getTracking } from "@/app/api/v1/gateway/submissions/[referenceNumber]/tracking/route";
import { GET as getTimeline } from "@/app/api/v1/timeline/public/references/[referenceNumber]/route";
import { generateApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db";
import { makeUser, tag } from "./fixtures";

const ALL_STATUSES = [
  "RECEIVED",
  "IN_REVIEW",
  "NEEDS_CLARIFICATION",
  "QUOTED",
  "CLOSED",
  "REJECTED",
  "CANCELLED",
  "COMPLETED",
] as const;

async function issueKey(userId: string, scopes: string[]) {
  const generated = generateApiKey();
  const row = await db.apiKey.create({
    data: {
      name: `Leads track key ${tag()}`,
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
      scopes,
      actingUserId: userId,
    },
  });
  return { id: row.id, token: generated.token };
}

function idemKey(): string {
  return `lead-${randomBytes(10).toString("hex")}`;
}

function postRequest(token: string, body: unknown, idem: string) {
  const headers = new Headers();
  headers.set("authorization", `Bearer ${token}`);
  headers.set("content-type", "application/json");
  headers.set("idempotency-key", idem);
  return new NextRequest("http://localhost/api/v1/gateway/submissions", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function getRequest(token: string | null, path: string) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new NextRequest(`http://localhost${path}`, { method: "GET", headers });
}

async function seedLead(writeToken: string, t: string) {
  const payload = {
    type: "Quick RFQ",
    name: `Track Person ${t}`,
    email: `track-${t}@example.com`,
    phone: "0917 555 9999",
    company: `Track Co ${t}`,
    tin: "999-888-777-000",
    message: `Confidential message body ${t}`,
  };
  const body = {
    submissionType: "RFQ",
    sourceSurface: "WEBSITE",
    submitterContext: { ip: "203.0.113.9", formType: "chat" },
    payload,
  };
  const res = await postLead(postRequest(writeToken, body, idemKey()));
  expect(res.status).toBe(201);
  const json = await res.json();
  return { referenceNumber: json.referenceNumber as string, payload };
}

describe("leads tracking reads", () => {
  it("answers the tracking read with exactly the allowlisted keys and no PII", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const writeKey = await issueKey(admin.id, ["leads:write"]);
    const readKey = await issueKey(admin.id, ["leads:read"]);
    const t = tag();
    const { referenceNumber, payload } = await seedLead(writeKey.token, t);

    const res = await getTracking(getRequest(readKey.token, `/api/v1/gateway/submissions/${referenceNumber}/tracking`), {
      params: Promise.resolve({ referenceNumber }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const json = JSON.parse(raw);
    expect(Object.keys(json).sort()).toEqual(["receivedAt", "referenceNumber", "status"]);
    expect(json.referenceNumber).toBe(referenceNumber);
    expect(json.status).toBe("RECEIVED");
    expect(typeof json.receivedAt).toBe("string");
    // The allowlist proof: none of the lead's own strings appear anywhere.
    for (const secret of [payload.name, payload.email, payload.company, payload.tin, payload.message, payload.phone]) {
      expect(raw).not.toContain(secret);
    }
  });

  it("round-trips every lead status", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const writeKey = await issueKey(admin.id, ["leads:write"]);
    const readKey = await issueKey(admin.id, ["leads:read"]);
    const { referenceNumber } = await seedLead(writeKey.token, tag());
    const lead = await db.lead.findUnique({ where: { number: referenceNumber } });
    for (const status of ALL_STATUSES) {
      // Service-layer write (the inbox-mediated version is PR 4's test).
      await db.lead.update({ where: { id: lead?.id }, data: { status } });
      const res = await getTracking(
        getRequest(readKey.token, `/api/v1/gateway/submissions/${referenceNumber}/tracking`),
        { params: Promise.resolve({ referenceNumber }) },
      );
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe(status);
    }
  });

  it("timeline returns event dates only, from the status-event rows", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const writeKey = await issueKey(admin.id, ["leads:write"]);
    const readKey = await issueKey(admin.id, ["leads:read"]);
    const { referenceNumber, payload } = await seedLead(writeKey.token, tag());
    const lead = await db.lead.findUnique({ where: { number: referenceNumber } });

    const first = await getTimeline(
      getRequest(readKey.token, `/api/v1/timeline/public/references/${referenceNumber}`),
      { params: Promise.resolve({ referenceNumber }) },
    );
    expect(first.status).toBe(200);
    const firstJson = await first.json();
    expect(Object.keys(firstJson)).toEqual(["events"]);
    expect(firstJson.events).toHaveLength(1);
    expect(Object.keys(firstJson.events[0])).toEqual(["occurredAt"]);

    // A status change WITHOUT an event row must not move the timeline.
    await db.lead.update({ where: { id: lead?.id }, data: { status: "QUOTED" } });
    const afterSilent = await getTimeline(
      getRequest(readKey.token, `/api/v1/timeline/public/references/${referenceNumber}`),
      { params: Promise.resolve({ referenceNumber }) },
    );
    expect((await afterSilent.json()).events).toHaveLength(1);

    // A service-layer event write shows up on re-read, dates only.
    // Run-relative, always after the lead creation event: the timeline
    // orders by the event timestamp, so a hard-coded instant breaks the
    // moment the wall clock passes it (it did, 2026-12-07 ~01:02 UTC).
    const when = new Date(Date.now() + 60 * 60 * 1000);
    await db.leadStatusEvent.create({ data: { leadId: lead?.id as string, status: "QUOTED", at: when } });
    const after = await getTimeline(
      getRequest(readKey.token, `/api/v1/timeline/public/references/${referenceNumber}`),
      { params: Promise.resolve({ referenceNumber }) },
    );
    const afterJson = await after.json();
    expect(afterJson.events).toHaveLength(2);
    expect(afterJson.events[1].occurredAt).toBe(when.toISOString());
    const raw = JSON.stringify(afterJson);
    expect(raw).not.toContain("QUOTED");
    expect(raw).not.toContain(payload.name);
    expect(raw).not.toContain(payload.email);
  });

  it("bounds the timeline to the newest events, still oldest-first", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const writeKey = await issueKey(admin.id, ["leads:write"]);
    const readKey = await issueKey(admin.id, ["leads:read"]);
    const { referenceNumber } = await seedLead(writeKey.token, tag());
    const lead = await db.lead.findUnique({ where: { number: referenceNumber } });
    // 1,005 further events at distinct minutes on top of the intake event.
    // Run-relative, always after the intake event: the intake event is
    // stamped with the wall clock, so a hard-coded base breaks the moment
    // the clock passes base + 1005 min (it did, 2026-12-08 ~00:45 PHT).
    const base = Date.now();
    await db.leadStatusEvent.createMany({
      data: Array.from({ length: 1005 }, (_, i) => ({
        leadId: lead?.id as string,
        status: "IN_REVIEW" as const,
        at: new Date(base + (i + 1) * 60_000),
      })),
    });
    const res = await getTimeline(
      getRequest(readKey.token, `/api/v1/timeline/public/references/${referenceNumber}`),
      { params: Promise.resolve({ referenceNumber }) },
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.events).toHaveLength(1000);
    const times = json.events.map((e: { occurredAt: string }) => e.occurredAt);
    expect(times).toEqual([...times].sort());
    expect(times[times.length - 1]).toBe(new Date(base + 1005 * 60_000).toISOString());
  });

  it("returns a lead whose number uses a non-LEAD prefix (scenario-hunt M1)", async () => {
    if (!env.hasDb) return;
    const { getLeadTracking } = await import("@/lib/leads/tracking");
    const t = tag();
    // Serial is digits-only and run-unique so the shape check passes and the
    // unique Lead.number never collides across runs sharing one test DB.
    const serial = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const number = `ENQ-2026-${serial}`;
    await db.lead.create({
      data: {
        number,
        submissionType: "RFQ",
        name: `Enquiry Person ${t}`,
        businessAddress: "",
        message: "Please quote.",
        sourceSurface: "WEBSITE",
        antiSpamState: "NOT_ASSERTED",
        payloadJson: { type: "Quick RFQ" },
        dedupeKey: `lead-m1-${t}-${serial}`,
      },
    });
    const found = await getLeadTracking(number);
    expect(found).not.toBeNull();
    expect(found?.referenceNumber).toBe(number);
    expect(found?.status).toBe("RECEIVED");
  });

  it("answers the same 404 for unknown and malformed references", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const readKey = await issueKey(admin.id, ["leads:read"]);
    for (const ref of ["LEAD-2026-999999", "LEAD-XYZ", "garbage", "SO-2026-000001", "LEAD-2026", ""]) {
      const res = await getTracking(getRequest(readKey.token, `/api/v1/gateway/submissions/${ref}/tracking`), {
        params: Promise.resolve({ referenceNumber: ref }),
      });
      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("not_found");
      const tl = await getTimeline(getRequest(readKey.token, `/api/v1/timeline/public/references/${ref}`), {
        params: Promise.resolve({ referenceNumber: ref }),
      });
      expect(tl.status).toBe(404);
    }
  });

  it("enforces the read scope and the view permission", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const viewer = await makeUser("viewer");
    const writeKey = await issueKey(admin.id, ["leads:write"]);
    const { referenceNumber } = await seedLead(writeKey.token, tag());
    const path = `/api/v1/gateway/submissions/${referenceNumber}/tracking`;
    const ctx = { params: Promise.resolve({ referenceNumber }) };

    const noKey = await getTracking(getRequest(null, path), ctx);
    expect(noKey.status).toBe(401);

    const writeOnly = await getTracking(getRequest(writeKey.token, path), ctx);
    expect(writeOnly.status).toBe(403);

    const readKey = await issueKey(viewer.id, ["leads:read"]);
    const ok = await getTracking(getRequest(readKey.token, path), ctx);
    expect(ok.status).toBe(200);
  });

  it("the timeline's first event carries the same instant as the track read's receivedAt", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const writeKey = await issueKey(admin.id, ["leads:write"]);
    const readKey = await issueKey(admin.id, ["leads:read"]);
    const { referenceNumber } = await seedLead(writeKey.token, tag());

    const track = await getTracking(
      getRequest(readKey.token, `/api/v1/gateway/submissions/${referenceNumber}/tracking`),
      { params: Promise.resolve({ referenceNumber }) },
    );
    expect(track.status).toBe(200);
    const trackJson = await track.json();

    const timeline = await getTimeline(
      getRequest(readKey.token, `/api/v1/timeline/public/references/${referenceNumber}`),
      { params: Promise.resolve({ referenceNumber }) },
    );
    expect(timeline.status).toBe(200);
    const timelineJson = await timeline.json();
    expect(timelineJson.events.length).toBeGreaterThanOrEqual(1);
    expect(timelineJson.events[0].occurredAt).toBe(trackJson.receivedAt);
  });
});
