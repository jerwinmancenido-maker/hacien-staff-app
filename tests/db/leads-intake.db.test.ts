// Leads intake (connect-direct plan PR 2) against MySQL 8 (TEST_DATABASE_URL).
// Exercises POST /api/v1/gateway/submissions through the real guard: auth
// failures, the per-path validation rules proven from the website's builders,
// the four real-shape acceptance fixtures, transport replay, the permanent
// record dedupe behind it, and the 256 KB guard cap measurement (R1).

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
import { API_BODY_MAX_BYTES } from "@/lib/api/guard";
import { hashRequestBody, IDEMPOTENCY_TTL_MS } from "@/lib/api/idempotency";
import { LEAD_IDEMPOTENCY_EXCLUDE_PATHS } from "@/lib/leads/intake";
import { generateApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db";
import { makeUser, tag } from "./fixtures";

async function issueKey(userId: string, scopes: string[], extra: { revokedAt?: Date } = {}) {
  const generated = generateApiKey();
  const row = await db.apiKey.create({
    data: {
      name: `Leads test key ${tag()}`,
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
      scopes,
      actingUserId: userId,
      revokedAt: extra.revokedAt ?? null,
    },
  });
  return { id: row.id, token: generated.token };
}

function idemKey(): string {
  return `lead-${randomBytes(10).toString("hex")}`;
}

function request(token: string | null, init: { body?: unknown; rawBody?: string; idem?: string | null } = {}) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  const payload = init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  if (payload !== undefined) headers.set("content-type", "application/json");
  if (init.idem) headers.set("idempotency-key", init.idem);
  return new NextRequest("http://localhost/api/v1/gateway/submissions", { method: "POST", headers, body: payload });
}

function envelope(payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    submissionType: "RFQ",
    sourceSurface: "WEBSITE",
    sourceUrl: "https://haciensolutions.com/",
    submitterContext: { ip: "203.0.113.9", formType: "chat" },
    clientMetadata: { userAgent: "Mozilla/5.0 (leads test)" },
    ...extra,
    payload,
  };
}

/** The guided-chat quote shape, field for field as the website builds it. */
function chatQuotePayload(t: string) {
  return {
    type: "Quick RFQ",
    name: `Quote Buyer ${t}`,
    email: `quote-${t}@example.com`,
    phone: "0917 555 1234",
    company: `Quote Co ${t}`,
    position: "Purchasing Officer",
    businessType: "Trading",
    procurementType: "Reseller",
    businessAddress: "Makati City, Metro Manila",
    tin: "123-456-789-000",
    buyerReference: "PO-2026-123",
    message: "Please quote 10 units of item X, delivered to Makati.",
    requirements: "10 units of item X",
    requirementBlocks: [{ category: "Hardware", details: "10 units of item X" }],
    requirementCount: 1,
    timeline: "Within this month",
    budgetRange: "PHP 50,000",
    notes: "",
  };
}

/** The website form RFQ shape: no businessAddress key at all. */
function formRfqPayload(t: string) {
  return {
    type: "Quick RFQ",
    name: `Form Buyer ${t}`,
    email: `form-${t}@example.com`,
    phone: "+63 2 8555 0100",
    company: `Form Co ${t}`,
    message: "RFQ from the website form.",
    attachmentName: "requirements.pdf",
    attachmentType: "application/pdf",
    attachmentSizeKb: 128,
    agreementAcceptedAt: "2026-12-06T10:15:00.000Z",
    agreementPolicyVersions: "terms v3.1; privacy v2.3",
  };
}

/** The guided-chat general inquiry shape (submissionType CONTACT). */
function chatInquiryPayload(t: string) {
  return {
    type: "Contact Inquiry",
    name: `Inquirer ${t}`,
    email: `inquiry-${t}@example.com`,
    company: "",
    inquiryType: "General",
    message: "Do you deliver to Cebu?",
  };
}

/** The callback shape: the builder sends email: "" and company: "" ALWAYS. */
function chatCallbackPayload(t: string) {
  return {
    type: "Callback Request",
    name: `Callback ${t}`,
    email: "",
    phone: "+63 917 555 1234",
    company: "",
  };
}

describe("leads intake", () => {
  it("rejects the auth failure set", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const t = tag();
    const body = envelope(chatQuotePayload(t));

    const noKey = await postLead(request(null, { body, idem: idemKey() }));
    expect(noKey.status).toBe(401);
    expect((await noKey.json()).error.code).toBe("unauthorized");

    const badKey = await postLead(request(randomBytes(32).toString("base64url"), { body, idem: idemKey() }));
    expect(badKey.status).toBe(401);

    const revoked = await issueKey(admin.id, ["leads:write"], { revokedAt: new Date() });
    const revokedRes = await postLead(request(revoked.token, { body, idem: idemKey() }));
    expect(revokedRes.status).toBe(401);
    expect((await revokedRes.json()).error.code).toBe("revoked");

    const wrongScope = await issueKey(admin.id, ["leads:read"]);
    const scopeRes = await postLead(request(wrongScope.token, { body, idem: idemKey() }));
    expect(scopeRes.status).toBe(403);
    expect((await scopeRes.json()).error.code).toBe("forbidden");

    // Scope present but the acting user (a viewer) lacks edit_data.
    const viewer = await makeUser("viewer");
    const viewerKey = await issueKey(viewer.id, ["leads:write"]);
    const permRes = await postLead(request(viewerKey.token, { body, idem: idemKey() }));
    expect(permRes.status).toBe(403);
    expect((await permRes.json()).error.code).toBe("forbidden");

    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(0);
  });

  it("requires a well-formed Idempotency-Key", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const body = envelope(chatQuotePayload(tag()));

    const missing = await postLead(request(key.token, { body }));
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.code).toBe("idempotency_key_required");

    // A too-short key parses to null in the guard, so it is answered exactly
    // like a missing one (the established guard behaviour on every endpoint).
    const malformed = await postLead(request(key.token, { body, idem: "short" }));
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error.code).toBe("idempotency_key_required");
  });

  it("accepts the chat quote fixture and unpacks the hot fields", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const payload = chatQuotePayload(t);
    const token = `turnstile-${t}-secret`;
    const body = envelope(payload, {
      turnstileToken: token,
      antiSpamVerification: { passed: true, score: 0.9, provider: "turnstile" },
    });
    const res = await postLead(request(key.token, { body, idem: idemKey() }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.referenceNumber).toMatch(/^LEAD-\d{4}-\d{6}$/);
    expect(json.tracking).toEqual({ status: "RECEIVED" });
    expect(json.duplicate).toBe(false);
    expect(json.ok).toBeUndefined();

    const lead = await db.lead.findUnique({ where: { number: json.referenceNumber } });
    expect(lead).toBeTruthy();
    expect(lead?.submissionType).toBe("RFQ");
    expect(lead?.name).toBe(payload.name);
    expect(lead?.email).toBe(payload.email);
    expect(lead?.companyName).toBe(payload.company);
    expect(lead?.tin).toBe(payload.tin);
    expect(lead?.businessAddress).toBe(payload.businessAddress);
    expect(lead?.requirementCount).toBe(1);
    expect(lead?.antiSpamState).toBe("ASSERTED_UNVERIFIED");
    expect(lead?.possibleDuplicate).toBe(false);
    // Payload stored verbatim; the raw Turnstile token is stored NOWHERE.
    expect(lead?.payloadJson).toEqual(payload);
    const storedJson = JSON.stringify(lead?.payloadJson) + JSON.stringify(lead?.antiSpamJson);
    expect(storedJson).not.toContain(token);
    expect(lead?.antiSpamJson).toEqual({ passed: true, score: 0.9, provider: "turnstile" });

    const events = await db.leadStatusEvent.findMany({ where: { leadId: lead?.id } });
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("RECEIVED");
    const audit = await db.auditLog.findFirst({ where: { entityType: "Lead", entityId: lead?.id, action: "create" } });
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit?.after)).toContain('"turnstileTokenPresent":true');
  });

  it("never persists a Turnstile token smuggled inside the payload", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const smuggled = `smuggled-${t}-token`;
    const payload = { ...chatQuotePayload(t), turnstileToken: smuggled };
    const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(res.status).toBe(201);
    const lead = await db.lead.findUnique({ where: { number: (await res.json()).referenceNumber } });
    const stored = lead?.payloadJson as Record<string, unknown>;
    expect(stored.turnstileToken).toBeUndefined();
    expect(JSON.stringify(lead?.payloadJson)).not.toContain(smuggled);
    expect(stored.name).toBe(payload.name);
    const audit = await db.auditLog.findFirst({ where: { entityType: "Lead", entityId: lead?.id, action: "create" } });
    expect(JSON.stringify(audit?.after)).toContain('"turnstileTokenPresent":true');
  });

  it("accepts the form RFQ fixture (no businessAddress key; attachment metadata stored)", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const payload = formRfqPayload(tag());
    const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(res.status).toBe(201);
    const json = await res.json();
    const lead = await db.lead.findUnique({ where: { number: json.referenceNumber } });
    expect(lead?.businessAddress).toBe("");
    expect(lead?.attachmentName).toBe("requirements.pdf");
    expect(lead?.attachmentType).toBe("application/pdf");
    expect(lead?.attachmentSizeKb).toBe(128);
    expect(lead?.agreementAcceptedAt).toBe("2026-12-06T10:15:00.000Z");
    expect(lead?.agreementPolicyVersions).toBe("terms v3.1; privacy v2.3");
    expect(lead?.antiSpamState).toBe("NOT_ASSERTED");
    expect(lead?.antiSpamJson).toBeNull();
  });

  it("accepts the chat inquiry fixture (CONTACT)", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const payload = chatInquiryPayload(tag());
    const res = await postLead(
      request(key.token, { body: envelope(payload, { submissionType: "CONTACT" }), idem: idemKey() }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findUnique({ where: { number: (await res.json()).referenceNumber } });
    expect(lead?.submissionType).toBe("CONTACT");
    expect(lead?.inquiryType).toBe("General");
    expect(lead?.message).toBe("Do you deliver to Cebu?");
  });

  it("accepts the callback fixture with email: '' exactly as its builder sends it", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const payload = chatCallbackPayload(tag());
    const res = await postLead(
      request(key.token, { body: envelope(payload, { submissionType: "CONTACT" }), idem: idemKey() }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findUnique({ where: { number: (await res.json()).referenceNumber } });
    expect(lead?.email).toBe("");
    expect(lead?.phone).toBe("+63 917 555 1234");
  });

  it("enforces the per-path validation rules with a fields map", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();

    const cases: Array<{ body: unknown; field: string }> = [
      // name always required
      { body: envelope({ ...chatQuotePayload(t), name: " " }), field: "name" },
      // email required off the callback path
      { body: envelope({ ...chatQuotePayload(t), email: "" }), field: "email" },
      // email must be valid
      { body: envelope({ ...chatQuotePayload(t), email: "not-an-email" }), field: "email" },
      // callback: a non-empty email must still be valid
      { body: envelope({ ...chatCallbackPayload(t), email: "not-an-email" }, { submissionType: "CONTACT" }), field: "email" },
      // callback: phone required and usable (>= 7 digits)
      { body: envelope({ ...chatCallbackPayload(t), phone: "" }, { submissionType: "CONTACT" }), field: "phone" },
      { body: envelope({ ...chatCallbackPayload(t), phone: "123" }, { submissionType: "CONTACT" }), field: "phone" },
      // over the website's standard cap
      { body: envelope({ ...chatQuotePayload(t), name: "x".repeat(601) }), field: "name" },
      // unknown submission type
      { body: envelope(chatQuotePayload(t), { submissionType: "ORDER" }), field: "submissionType" },
    ];
    for (const c of cases) {
      const res = await postLead(request(key.token, { body: c.body, idem: idemKey() }));
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("validation");
      expect(json.error.fields).toHaveProperty(c.field);
    }
    expect(await db.lead.count({ where: { email: { contains: t } } })).toBe(0);
  });

  it("reads the company from the fallback keys", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    for (const [field, value] of [
      ["companyName", `Via Name ${t}`],
      ["organizationName", `Via Org ${t}`],
    ] as const) {
      const payload = { ...chatQuotePayload(t), company: "", [field]: value, email: `${field}-${t}@example.com` };
      const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
      expect(res.status).toBe(201);
      const lead = await db.lead.findUnique({ where: { number: (await res.json()).referenceNumber } });
      expect(lead?.companyName).toBe(value);
    }
  });

  it("replays an idempotent retry verbatim and creates exactly one lead", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const body = envelope(chatQuotePayload(t));
    const idem = idemKey();
    const first = await postLead(request(key.token, { body, idem }));
    expect(first.status).toBe(201);
    const firstJson = await first.json();

    const replay = await postLead(request(key.token, { body, idem }));
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(await replay.json()).toEqual(firstJson);
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(1);
  });

  it("answers 409 when the same key carries a different body", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const first = await postLead(request(key.token, { body: envelope(chatQuotePayload(t)), idem }));
    expect(first.status).toBe(201);
    const conflict = await postLead(
      request(key.token, { body: envelope({ ...chatQuotePayload(t), message: "changed" }), idem }),
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("idempotency_conflict");
  });

  it("replays a retry that differs only in the Turnstile token", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const first = await postLead(
      request(key.token, { body: envelope(chatQuotePayload(t), { turnstileToken: "token-attempt-1" }), idem }),
    );
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    // The website rebuilds the envelope per attempt and a Turnstile token is
    // single-use, so the retry necessarily carries a different one.
    const retry = await postLead(
      request(key.token, { body: envelope(chatQuotePayload(t), { turnstileToken: "token-attempt-2" }), idem }),
    );
    expect(retry.status).toBe(201);
    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual(firstJson);
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(1);
  });

  it("replays a retry that differs only in antiSpamVerification.verifiedAt", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const antiSpam = (verifiedAt: string) => ({
      antiSpamVerification: { verifiedAt, hostname: "haciensolutions.com" },
    });
    const first = await postLead(
      request(key.token, { body: envelope(chatQuotePayload(t), antiSpam("2026-12-07T01:00:00.000Z")), idem }),
    );
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    const retry = await postLead(
      request(key.token, { body: envelope(chatQuotePayload(t), antiSpam("2026-12-07T01:00:07.000Z")), idem }),
    );
    expect(retry.status).toBe(201);
    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual(firstJson);
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(1);
  });

  it("replays a retry that differs only in submitterContext.ip", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const first = await postLead(request(key.token, { body: envelope(chatQuotePayload(t)), idem }));
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    // A retry from a mobile network can arrive from a different address.
    const retry = await postLead(
      request(key.token, {
        body: envelope(chatQuotePayload(t), { submitterContext: { ip: "198.51.100.7", formType: "chat" } }),
        idem,
      }),
    );
    expect(retry.status).toBe(201);
    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual(firstJson);
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(1);
  });

  it("replays a retry that differs only in payload.submittedAt", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const stamped = (submittedAt: string) => ({ ...chatQuotePayload(t), submittedAt });
    const first = await postLead(request(key.token, { body: envelope(stamped("2026-12-07T01:00:00.000Z")), idem }));
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    const retry = await postLead(request(key.token, { body: envelope(stamped("2026-12-07T01:00:05.000Z")), idem }));
    expect(retry.status).toBe(201);
    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual(firstJson);
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(1);
  });

  it("still conflicts when a retry changes a stable field (email)", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const first = await postLead(
      request(key.token, { body: envelope(chatQuotePayload(t), { turnstileToken: "token-attempt-1" }), idem }),
    );
    expect(first.status).toBe(201);
    const conflict = await postLead(
      request(key.token, {
        body: envelope({ ...chatQuotePayload(t), email: `other-${t}@example.com` }, { turnstileToken: "token-attempt-2" }),
        idem,
      }),
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("idempotency_conflict");
    expect(await db.lead.count({ where: { email: `other-${t}@example.com` } })).toBe(0);
  });

  it("still conflicts when a retry flips antiSpamVerification.passed", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const antiSpam = (passed: boolean) => ({
      antiSpamVerification: { passed, source: "website-server-action", verifiedAt: "2026-12-07T01:00:00.000Z" },
    });
    const first = await postLead(request(key.token, { body: envelope(chatQuotePayload(t), antiSpam(true)), idem }));
    expect(first.status).toBe(201);
    // Only verifiedAt is volatile; the verification outcome is a stable
    // fact, so flipping it under the same key is a different request.
    const conflict = await postLead(request(key.token, { body: envelope(chatQuotePayload(t), antiSpam(false)), idem }));
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("idempotency_conflict");
  });

  it("still conflicts when a retry changes submitterContext.formType", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const first = await postLead(request(key.token, { body: envelope(chatQuotePayload(t)), idem }));
    expect(first.status).toBe(201);
    // Only the ip is volatile; the form type is stable content.
    const conflict = await postLead(
      request(key.token, {
        body: envelope(chatQuotePayload(t), { submitterContext: { ip: "203.0.113.9", formType: "support-form" } }),
        idem,
      }),
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("idempotency_conflict");
  });

  it("answers 409 while the same key is still in progress", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const body = envelope(chatQuotePayload(t));
    const idem = idemKey();
    await db.apiCallLog.create({
      data: {
        apiKeyId: key.id,
        method: "POST",
        path: "/api/v1/gateway/submissions",
        status: 0,
        kind: "write",
        idempotencyKey: idem,
        // The hash the route itself stores for this body (projection applied).
        requestHash: hashRequestBody(body, LEAD_IDEMPOTENCY_EXCLUDE_PATHS),
        at: new Date(),
      },
    });
    const res = await postLead(request(key.token, { body, idem }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("idempotency_in_progress");
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(0);
  });

  it("record dedupe answers 200 + the original reference after the replay window", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const body = envelope(chatQuotePayload(t));
    const idem = idemKey();
    const first = await postLead(request(key.token, { body, idem }));
    expect(first.status).toBe(201);
    const firstJson = await first.json();

    // Age the settled transport claim past the 24 h replay window; the guard
    // then lets the handler run again, and the RECORD dedupe must answer.
    await db.apiCallLog.updateMany({
      where: { apiKeyId: key.id, idempotencyKey: idem },
      data: { at: new Date(Date.now() - IDEMPOTENCY_TTL_MS - 1000) },
    });
    const again = await postLead(request(key.token, { body, idem }));
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotency-replayed")).toBeNull();
    const againJson = await again.json();
    expect(againJson.referenceNumber).toBe(firstJson.referenceNumber);
    expect(againJson.duplicate).toBe(true);
    expect(await db.lead.count({ where: { email: `quote-${t}@example.com` } })).toBe(1);
  });

  it("flags a soft duplicate: a different key, same email + type, inside 24 h", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const payload = chatQuotePayload(t);
    const first = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    const second = await postLead(
      request(key.token, { body: envelope({ ...payload, name: `Other Sender ${t}` }), idem: idemKey() }),
    );
    expect(second.status).toBe(201);
    const secondJson = await second.json();
    expect(secondJson.duplicate).toBe(false);
    expect(secondJson.referenceNumber).not.toBe(firstJson.referenceNumber);
    const secondLead = await db.lead.findUnique({ where: { number: secondJson.referenceNumber } });
    expect(secondLead?.possibleDuplicate).toBe(true);
  });

  it("stores the buyer-match proposal from the contact cascade", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const customer = await db.customer.create({
      data: { name: `Match Co ${t}`, withholdingType: "NONE", defaultWithholding: [], defaultTerms: null },
    });
    const contact = await db.contact.create({
      data: { customerId: customer.id, name: `Match Person ${t}`, email: `match-${t}@example.com`, phone: "" },
    });
    const payload = { ...chatQuotePayload(t), email: `match-${t}@example.com`, company: "Unrelated Name" };
    const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(res.status).toBe(201);
    const lead = await db.lead.findUnique({ where: { number: (await res.json()).referenceNumber } });
    expect(lead?.matchedContactId).toBe(contact.id);
    expect(lead?.matchedCustomerId).toBe(customer.id);
  });

  it("R1: the website's worst-case payload fits the 256 KB guard cap", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    // The website's composed requirements string is capped at 100,000 chars
    // and the same content travels again inside requirementBlocks.
    const big = "r".repeat(100_000);
    const payload = {
      ...chatQuotePayload(t),
      message: "m".repeat(4_000),
      requirements: big,
      requirementBlocks: [{ category: "Bulk", details: big }],
      requirementCount: 1,
    };
    const body = envelope(payload);
    const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
    // Measured worst case: ~208 KB — under the cap, so the lead must land.
    expect(bytes).toBeLessThan(API_BODY_MAX_BYTES);
    const res = await postLead(request(key.token, { body, idem: idemKey() }));
    expect(res.status).toBe(201);
    const lead = await db.lead.findUnique({ where: { number: (await res.json()).referenceNumber } });
    expect(lead?.requirementCount).toBe(1);
  });

  it("rejects a body over the 256 KB cap with 413", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const rawBody = JSON.stringify(envelope({ ...chatQuotePayload(tag()), message: "x".repeat(300_000) }));
    const res = await postLead(request(key.token, { rawBody, idem: idemKey() }));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("payload_too_large");
  });
});

// Round-1 review follow-up (PR #516 findings): the fields-map caps must
// match the actual VarChar widths so an over-cap value is a 400 with a
// fields entry, never a DB-width 500; the integer fields are range-checked
// to the signed-Int domain; fallback validation is lazy (only the winning
// value is checked); absent attachment fields store null; and the match
// cascade carries the store pattern's guards (active / not archived /
// customer-linked, deterministic order, exactly-one-distinct-customer).
describe("leads intake — round-1 review follow-up", () => {
  it("caps envelope fields at their column widths: 400 with fields, never a 500", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const cases: Array<{ body: unknown; field: string }> = [
      {
        body: envelope(chatQuotePayload(t), { sourceSurface: "S".repeat(41) }),
        field: "sourceSurface",
      },
      {
        body: envelope(chatQuotePayload(t), {
          submitterContext: { ip: "1".repeat(65), formType: "chat" },
        }),
        field: "submitterIp",
      },
      {
        body: envelope({ ...formRfqPayload(t), attachmentType: "a".repeat(192) }),
        field: "attachmentType",
      },
      {
        body: envelope({
          ...formRfqPayload(t),
          agreementAcceptedAt: `2026-12-06T10:15:00.000Z${"x".repeat(64)}`,
        }),
        field: "agreementAcceptedAt",
      },
      {
        body: envelope({ ...formRfqPayload(t), agreementPolicyVersions: "v".repeat(4001) }),
        field: "agreementPolicyVersions",
      },
    ];
    for (const c of cases) {
      const res = await postLead(request(key.token, { body: c.body, idem: idemKey() }));
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("validation");
      expect(json.error.fields).toHaveProperty(c.field);
    }
    expect(await db.lead.count({ where: { email: { contains: t } } })).toBe(0);
  });

  it("range-checks the integer fields to 0..2^31-1: 400 outside, never a 500 or a silent store", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const cases: Array<{ patch: Record<string, unknown>; field: string }> = [
      { patch: { attachmentSizeKb: 2_147_483_648 }, field: "attachmentSizeKb" },
      { patch: { attachmentSizeKb: -5 }, field: "attachmentSizeKb" },
      { patch: { requirementCount: 2_147_483_648 }, field: "requirementCount" },
    ];
    for (const c of cases) {
      const res = await postLead(
        request(key.token, {
          body: envelope({ ...formRfqPayload(t), ...c.patch }),
          idem: idemKey(),
        }),
      );
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe("validation");
      expect(json.error.fields).toHaveProperty(c.field);
    }
    expect(await db.lead.count({ where: { email: { contains: t } } })).toBe(0);

    // The top of the range itself is a valid value.
    const ok = await postLead(
      request(key.token, {
        body: envelope({ ...formRfqPayload(t), attachmentSizeKb: 2_147_483_647 }),
        idem: idemKey(),
      }),
    );
    expect(ok.status).toBe(201);
    const lead = await db.lead.findFirst({ where: { email: { contains: t } } });
    expect(lead?.attachmentSizeKb).toBe(2_147_483_647);
  });

  it("validates fallbacks lazily: an over-cap UNUSED fallback does not refuse a valid lead", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();

    // message wins over notes: the over-cap notes must not 400 the lead.
    const withNotes = await postLead(
      request(key.token, {
        body: envelope({ ...chatQuotePayload(t), notes: "n".repeat(4001) }),
        idem: idemKey(),
      }),
    );
    expect(withNotes.status).toBe(201);
    const leadA = await db.lead.findFirst({ where: { email: `quote-${t}@example.com` } });
    expect(leadA?.message).toBe(chatQuotePayload(t).message);

    // company wins over companyName: the over-cap companyName must not 400.
    const withCompanyName = await postLead(
      request(key.token, {
        body: envelope({
          ...chatQuotePayload(t),
          email: `lazy-${t}@example.com`,
          companyName: "c".repeat(601),
        }),
        idem: idemKey(),
      }),
    );
    expect(withCompanyName.status).toBe(201);
    const leadB = await db.lead.findFirst({ where: { email: `lazy-${t}@example.com` } });
    expect(leadB?.companyName).toBe(chatQuotePayload(t).company);
  });

  it("stores absent attachment fields as null, not empty strings", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const res = await postLead(
      request(key.token, { body: envelope(chatQuotePayload(t)), idem: idemKey() }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findFirst({ where: { email: `quote-${t}@example.com` } });
    expect(lead?.attachmentName).toBeNull();
    expect(lead?.attachmentType).toBeNull();
    expect(lead?.attachmentSizeKb).toBeNull();
  });

  it("match cascade: an email shared by contacts of two customers proposes nothing", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const email = `shared-${t}@example.com`;
    const mkCustomer = (name: string) =>
      db.customer.create({
        data: { name, withholdingType: "NONE", defaultWithholding: [], defaultTerms: null },
      });
    const custA = await mkCustomer(`Shared A ${t}`);
    const custB = await mkCustomer(`Shared B ${t}`);
    await db.contact.create({ data: { customerId: custA.id, name: "A Person", email, phone: "" } });
    await db.contact.create({ data: { customerId: custB.id, name: "B Person", email, phone: "" } });

    const res = await postLead(
      request(key.token, {
        body: envelope({ ...chatQuotePayload(t), email }),
        idem: idemKey(),
      }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findFirst({ where: { email } });
    expect(lead?.matchedCustomerId).toBeNull();
    expect(lead?.matchedContactId).toBeNull();
  });

  it("record dedupe answers before validation: a re-post that fails today's caps still returns the original", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const idem = idemKey();
    const first = await postLead(
      request(key.token, { body: envelope(formRfqPayload(t)), idem }),
    );
    expect(first.status).toBe(201);
    const firstJson = await first.json();

    // Age the transport claim past the 24 h replay window, then re-post
    // the same key carrying a value the widened validation refuses
    // (negative attachment size): the record dedupe, not the validator,
    // must answer — the key is the dedupe contract.
    await db.apiCallLog.updateMany({
      where: { apiKeyId: key.id, idempotencyKey: idem },
      data: { at: new Date(Date.now() - IDEMPOTENCY_TTL_MS - 1000) },
    });
    const again = await postLead(
      request(key.token, {
        body: envelope({ ...formRfqPayload(t), attachmentSizeKb: -5 }),
        idem,
      }),
    );
    expect(again.status).toBe(200);
    const againJson = await again.json();
    expect(againJson.referenceNumber).toBe(firstJson.referenceNumber);
    expect(againJson.duplicate).toBe(true);
    expect(await db.lead.count({ where: { email: `form-${t}@example.com` } })).toBe(1);
  });

  it("match cascade: an ambiguous email falls through to a unique exact-name match", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const email = `fallthrough-${t}@example.com`;
    const mkCustomer = (name: string) =>
      db.customer.create({
        data: { name, withholdingType: "NONE", defaultWithholding: [], defaultTerms: null },
      });
    const custA = await mkCustomer(`Fall A ${t}`);
    const custB = await mkCustomer(`Fall B ${t}`);
    await db.contact.create({ data: { customerId: custA.id, name: "A Person", email, phone: "" } });
    await db.contact.create({ data: { customerId: custB.id, name: "B Person", email, phone: "" } });
    // The payload's company names exactly one other customer. The store
    // pattern (proposeMatch) returns null from an ambiguous contact step
    // and the cascade continues, so the exact-name step proposes it.
    const named = await mkCustomer(`Quote Co ${t}`);

    const res = await postLead(
      request(key.token, {
        body: envelope({ ...chatQuotePayload(t), email }),
        idem: idemKey(),
      }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findFirst({ where: { email } });
    expect(lead?.matchedCustomerId).toBe(named.id);
    expect(lead?.matchedContactId).toBeNull();
  });

  it("match cascade: two contacts of the SAME customer still propose that customer", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const email = `same-${t}@example.com`;
    const customer = await db.customer.create({
      data: {
        name: `Same Co ${t}`,
        withholdingType: "NONE",
        defaultWithholding: [],
        defaultTerms: null,
      },
    });
    const c1 = await db.contact.create({
      data: { customerId: customer.id, name: "First Person", email, phone: "" },
    });
    const c2 = await db.contact.create({
      data: { customerId: customer.id, name: "Second Person", email, phone: "", isMain: true },
    });

    const res = await postLead(
      request(key.token, {
        body: envelope({ ...chatQuotePayload(t), email }),
        idem: idemKey(),
      }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findFirst({ where: { email } });
    expect(lead?.matchedCustomerId).toBe(customer.id);
    // The store pattern's ordering (isMain first) picks the main contact.
    expect(lead?.matchedContactId).toBe(c2.id);
    expect(c1.id).not.toBe(c2.id);
  });

  it("match cascade: archived, inactive and supplier-only contacts are not proposed", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const customer = await db.customer.create({
      data: {
        name: `Guard Co ${t}`,
        withholdingType: "NONE",
        defaultWithholding: [],
        defaultTerms: null,
      },
    });
    const cases: Array<{
      email: string;
      data: { customerId: string | null; name: string; archivedAt?: Date; active?: boolean };
    }> = [
      {
        email: `arch-${t}@example.com`,
        data: { customerId: customer.id, name: "Arch Person", archivedAt: new Date() },
      },
      {
        email: `inact-${t}@example.com`,
        data: { customerId: customer.id, name: "Inact Person", active: false },
      },
      {
        email: `supp-${t}@example.com`,
        data: { customerId: null, name: "Supplier Person" },
      },
    ];
    for (const c of cases) {
      await db.contact.create({ data: { ...c.data, email: c.email, phone: "" } });
      const res = await postLead(
        request(key.token, {
          body: envelope({ ...chatQuotePayload(t), email: c.email }),
          idem: idemKey(),
        }),
      );
      expect(res.status).toBe(201);
      const lead = await db.lead.findFirst({ where: { email: c.email } });
      expect(lead?.matchedCustomerId).toBeNull();
      expect(lead?.matchedContactId).toBeNull();
    }
  });

  it("match cascade: an exact name shared by two active customers proposes nothing", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const name = `Twin Co ${t}`;
    for (let i = 0; i < 2; i++) {
      await db.customer.create({
        data: { name, withholdingType: "NONE", defaultWithholding: [], defaultTerms: null },
      });
    }
    const res = await postLead(
      request(key.token, {
        body: envelope({ ...chatQuotePayload(t), company: name }),
        idem: idemKey(),
      }),
    );
    expect(res.status).toBe(201);
    const lead = await db.lead.findFirst({ where: { email: `quote-${t}@example.com` } });
    expect(lead?.matchedCustomerId).toBeNull();
    expect(lead?.matchedContactId).toBeNull();
  });
});

// LEAD-2026-000023 regression: the Describe-requirements builder shape —
// NO message key at all; the customer's ask rides in `notes`, with the
// formatted requirement lines alongside. The ERP suite modelled every
// other builder but never this one, so the sentinel rode in untested.
describe("leads intake — Describe-requirements shape (LEAD-2026-000023)", () => {
  function describeRequirementsPayload(t: string, notes: string) {
    return {
      type: "Universal RFQ Gateway Submission",
      intakePath: "Describe requirements",
      name: `Describe Buyer ${t}`,
      email: `describe-${t}@example.com`,
      phone: "0917 555 1234",
      company: `Describe Co ${t}`,
      location: "Quiapo, Manila",
      targetDate: "before December 30",
      notes,
      requirements: "2 units of Widget A\n1 unit of Widget B",
      requirementBlocks: [
        { category: "Hardware", details: "2 units of Widget A" },
        { category: "Hardware", details: "1 unit of Widget B" },
      ],
      requirementCount: 2,
      agreementAcceptedAt: "2026-12-28T04:04:06.592Z",
      agreementPolicyVersions: "terms:v2.2, privacy:v2.8",
    };
  }

  it("saves the notes text as the message when no message key is sent", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const notes = `Please quote 2 units of Widget A and 1 unit of Widget B, delivered to Quiapo (${t}).`;
    const payload = describeRequirementsPayload(t, notes);
    const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(res.status).toBe(201);
    const json = await res.json();
    const lead = await db.lead.findUnique({ where: { number: json.referenceNumber } });
    expect(lead?.message).toBe(notes);
    expect(lead?.messagePlaceholder).toBe(false);
    expect(lead?.requirementCount).toBe(2);
    expect(lead?.payloadJson).toEqual(payload);
  });

  it("a sentinel in notes is accepted with an empty message, the flag set, and the payload verbatim", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const payload = describeRequirementsPayload(t, "<UNKNOWN>");
    const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.duplicate).toBe(false);
    const lead = await db.lead.findUnique({ where: { number: json.referenceNumber } });
    expect(lead).toBeTruthy();
    expect(lead?.message).toBe("");
    expect(lead?.messagePlaceholder).toBe(true);
    // Only the message value is blanked: the lead's real substance
    // elsewhere (requirement blocks/lines) is stored untouched, and the
    // lead itself is accepted, never rejected or hidden.
    expect(lead?.requirementCount).toBe(2);
    // The raw submission is preserved exactly as sent — sentinel included.
    expect(lead?.payloadJson).toEqual(payload);
    expect((lead?.payloadJson as { notes?: string }).notes).toBe("<UNKNOWN>");
  });

  it("a real message containing the word unknown saves untouched (control)", async () => {
    if (!env.hasDb) return;
    const admin = await makeUser("costs");
    const key = await issueKey(admin.id, ["leads:write"]);
    const t = tag();
    const payload = {
      ...describeRequirementsPayload(t, ""),
      message: "We need 5 units; the exact model is unknown to us.",
    };
    const res = await postLead(request(key.token, { body: envelope(payload), idem: idemKey() }));
    expect(res.status).toBe(201);
    const json = await res.json();
    const lead = await db.lead.findUnique({ where: { number: json.referenceNumber } });
    expect(lead?.message).toBe("We need 5 units; the exact model is unknown to us.");
    expect(lead?.messagePlaceholder).toBe(false);
  });
});
