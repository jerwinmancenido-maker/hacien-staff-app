// Website leads intake (connect-direct plan, PR 2): the website posts every
// chat/form lead to POST /api/v1/gateway/submissions on the ERP itself. The
// route is a thin withApi wrapper; this service owns parse, validation,
// dedupe, the buyer-match proposal and the write.
//
// Mirrors the store-orders intake shape, with the plan's deltas:
//  - per-path required-field rules proven from the website's builders
//    (name always; email required + valid except on the callback path, whose
//    builder sends email: "" unconditionally; phone required + usable only
//    on the callback path; company never required);
//  - field caps mirror the website's own validation (600 standard / 4,000
//    long-text / 254 email) so anything the website accepts, the ERP accepts;
//  - anti-spam is Option B: the antiSpamVerification block is stored
//    verbatim and stamped ASSERTED_UNVERIFIED (NOT_ASSERTED when absent);
//    the raw Turnstile token is read-and-dropped — only its presence is
//    recorded (in the audit row), never its value;
//  - dedupe is permanent on the Idempotency-Key value (Lead.dedupeKey),
//    checked before AND inside the create transaction; a soft
//    possibleDuplicate flag marks a different key with the same
//    email + submission type inside 24 h;
//  - no email is sent for a lead (staff work the inbox).

import { Prisma, type LeadSubmissionType } from "@prisma/client";
import { writeAudit } from "../audit";
import type { ApiActor } from "../api/keys";
import { ApiError } from "../api/errors";
import { db, isUniqueViolation } from "../db";
import { findNearNameMatches } from "../duplicates";
import { allocateDocNumber, ensureSeries } from "../documents/series";
import { TIME_ZONE } from "../format";
import { isValidEmail } from "../messaging/phone";
import { getSettingsSnapshot } from "../settings";

/** Soft-duplicate window: a second key with the same email + type inside
 *  24 h is flagged, never refused (plan §2.1; leads-local constant). */
export const LEAD_DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

const STANDARD_CAP = 600;
const LONG_CAP = 4000;
const EMAIL_CAP = 254;
const SUBMISSION_TYPES: readonly LeadSubmissionType[] = ["RFQ", "SUPPORT", "CONTACT"];
/** The website's callback builder sends payload.type exactly like this. */
const CALLBACK_TYPE = "Callback Request";

type Fields = Record<string, string>;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function optString(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

/** Trimmed string value with the field cap applied to the fields map. */
function capped(fields: Fields, key: string, v: unknown, cap: number, label: string): string {
  const s = optString(v);
  if (s.length > cap) fields[key] = `${label} is too long (max ${cap} characters).`;
  return s;
}

function firstNonEmpty(...values: string[]): string {
  for (const v of values) if (v) return v;
  return "";
}

export interface ParsedLead {
  submissionType: LeadSubmissionType;
  sourceSurface: string;
  sourceUrl: string;
  submitterIp: string;
  userAgent: string;
  payload: Record<string, unknown>;
  payloadType: string;
  name: string;
  email: string;
  phone: string;
  companyName: string;
  position: string;
  businessType: string;
  procurementType: string;
  businessAddress: string;
  tin: string;
  buyerReference: string;
  location: string;
  targetDate: string;
  budgetRange: string;
  inquiryType: string;
  message: string;
  requirementCount: number | null;
  attachmentName: string;
  attachmentType: string;
  attachmentSizeKb: number | null;
  agreementAcceptedAt: string | null;
  agreementPolicyVersions: string | null;
  antiSpamJson: unknown;
  antiSpamState: "ASSERTED_UNVERIFIED" | "NOT_ASSERTED";
  turnstileTokenPresent: boolean;
}

export function parseLeadIntake(body: unknown, fields: Fields): ParsedLead | null {
  const root = asRecord(body);
  if (!root) {
    fields.body = "Expected a JSON object.";
    return null;
  }
  const rawPayload = asRecord(root.payload);
  if (!rawPayload) {
    fields.payload = "A payload object is required.";
    return null;
  }
  // The token's one legitimate home is the envelope (handled below). If a
  // sender ever places a turnstileToken inside the payload, the stored copy
  // drops that key: the raw token is never persisted anywhere (plan §3).
  const payloadTokenPresent =
    typeof rawPayload.turnstileToken === "string" && rawPayload.turnstileToken.length > 0;
  const payload: Record<string, unknown> = payloadTokenPresent
    ? Object.fromEntries(Object.entries(rawPayload).filter(([k]) => k !== "turnstileToken"))
    : rawPayload;

  const rawType = optString(root.submissionType);
  const submissionType = (SUBMISSION_TYPES as readonly string[]).includes(rawType)
    ? (rawType as LeadSubmissionType)
    : null;
  if (!submissionType) fields.submissionType = "Submission type must be RFQ, SUPPORT or CONTACT.";

  const submitter = asRecord(root.submitterContext);
  const clientMeta = asRecord(root.clientMetadata);
  const payloadType = optString(payload.type);
  const isCallback = payloadType === CALLBACK_TYPE;

  // --- Envelope ------------------------------------------------------------
  const sourceSurface = capped(fields, "sourceSurface", root.sourceSurface, STANDARD_CAP, "Source") || "WEBSITE";
  const sourceUrl = capped(fields, "sourceUrl", root.sourceUrl, LONG_CAP, "Source URL");
  const submitterIp = capped(fields, "submitterIp", submitter?.ip, STANDARD_CAP, "Submitter IP");
  const userAgent = capped(fields, "userAgent", clientMeta?.userAgent, LONG_CAP, "User agent");

  // Anti-spam (Option B): the verification block is stored verbatim; the raw
  // Turnstile token is read for presence only and never stored anywhere.
  const antiSpamRaw = root.antiSpamVerification;
  const antiSpamPresent = antiSpamRaw !== undefined && antiSpamRaw !== null;
  const turnstileTokenPresent =
    (typeof root.turnstileToken === "string" && root.turnstileToken.length > 0) || payloadTokenPresent;

  // --- Payload fields (caps mirror the website's validation) ----------------
  const name = capped(fields, "name", payload.name, STANDARD_CAP, "Name");
  if (!name) fields.name = "Name is required.";

  const email = capped(fields, "email", payload.email, EMAIL_CAP, "Email");
  if (isCallback) {
    // The callback builder sends email: "" unconditionally; a non-empty
    // callback email must still be a valid address.
    if (email && !isValidEmail(email)) fields.email = "Enter a valid email address.";
  } else if (!email) {
    fields.email = "Email is required.";
  } else if (!isValidEmail(email)) {
    fields.email = "Enter a valid email address.";
  }

  const phone = capped(fields, "phone", payload.phone, STANDARD_CAP, "Phone");
  if (isCallback) {
    if (!phone) fields.phone = "Phone is required for a callback request.";
    else if (phone.replace(/\D/g, "").length < 7) fields.phone = "Enter a usable phone number.";
  }

  const companyName = firstNonEmpty(
    capped(fields, "company", payload.company, STANDARD_CAP, "Company"),
    capped(fields, "companyName", payload.companyName, STANDARD_CAP, "Company"),
    capped(fields, "organizationName", payload.organizationName, STANDARD_CAP, "Company"),
  );
  const position = capped(fields, "position", payload.position, STANDARD_CAP, "Position");
  const businessType = capped(fields, "businessType", payload.businessType, STANDARD_CAP, "Business type");
  const procurementType = capped(fields, "procurementType", payload.procurementType, STANDARD_CAP, "Procurement type");
  // businessAddress and message have no DB default: coalesce deliberately.
  const businessAddress = capped(fields, "businessAddress", payload.businessAddress, LONG_CAP, "Business address");
  const tin = capped(fields, "tin", payload.tin, STANDARD_CAP, "TIN");
  const buyerReference = capped(fields, "buyerReference", payload.buyerReference, STANDARD_CAP, "Buyer reference");
  const location = capped(fields, "location", payload.location, STANDARD_CAP, "Location");
  const targetDate = capped(fields, "targetDate", payload.targetDate, STANDARD_CAP, "Target date");
  const budgetRange = capped(fields, "budgetRange", payload.budgetRange, STANDARD_CAP, "Budget range");
  const inquiryType = capped(fields, "inquiryType", payload.inquiryType, STANDARD_CAP, "Inquiry type");

  const message = firstNonEmpty(
    capped(fields, "message", payload.message, LONG_CAP, "Message"),
    capped(fields, "notes", payload.notes, LONG_CAP, "Notes"),
    capped(fields, "need", payload.need, LONG_CAP, "Need"),
    capped(fields, "details", payload.details, LONG_CAP, "Details"),
  );

  let requirementCount: number | null = null;
  if (typeof payload.requirementCount === "number" && Number.isInteger(payload.requirementCount) && payload.requirementCount >= 0) {
    requirementCount = payload.requirementCount;
  } else if (Array.isArray(payload.requirementBlocks)) {
    requirementCount = payload.requirementBlocks.length;
  }

  const attachmentName = capped(fields, "attachmentName", payload.attachmentName, STANDARD_CAP, "Attachment name");
  const attachmentType = capped(fields, "attachmentType", payload.attachmentType, STANDARD_CAP, "Attachment type");
  let attachmentSizeKb: number | null = null;
  if (typeof payload.attachmentSizeKb === "number" && Number.isFinite(payload.attachmentSizeKb)) {
    attachmentSizeKb = Math.round(payload.attachmentSizeKb);
  }
  const agreementAcceptedAt = optString(payload.agreementAcceptedAt) || null;
  const agreementPolicyVersions = optString(payload.agreementPolicyVersions) || null;

  if (!submissionType || Object.keys(fields).length > 0) return null;
  return {
    submissionType,
    sourceSurface,
    sourceUrl,
    submitterIp,
    userAgent,
    payload,
    payloadType,
    name,
    email,
    phone,
    companyName,
    position,
    businessType,
    procurementType,
    businessAddress,
    tin,
    buyerReference,
    location,
    targetDate,
    budgetRange,
    inquiryType,
    message,
    requirementCount,
    attachmentName,
    attachmentType,
    attachmentSizeKb,
    agreementAcceptedAt,
    agreementPolicyVersions,
    antiSpamJson: antiSpamPresent ? antiSpamRaw : null,
    antiSpamState: antiSpamPresent ? "ASSERTED_UNVERIFIED" : "NOT_ASSERTED",
    turnstileTokenPresent,
  };
}

/**
 * Buyer-match proposal: the store-intake cascade (plan §2.1) — Contact by
 * email, then Contact by phone, then a Customer by exact name, then the
 * near-name fallback. A proposal only: it never merges or writes the match
 * target, and a miss simply stores no ids.
 */
async function proposeLeadMatch(parsed: ParsedLead): Promise<{ customerId: string | null; contactId: string | null }> {
  if (parsed.email) {
    const contact = await db.contact.findFirst({
      where: { email: parsed.email },
      select: { id: true, customerId: true },
    });
    if (contact) return { customerId: contact.customerId, contactId: contact.id };
  }
  if (parsed.phone) {
    const contact = await db.contact.findFirst({
      where: { phone: parsed.phone },
      select: { id: true, customerId: true },
    });
    if (contact) return { customerId: contact.customerId, contactId: contact.id };
  }
  const candidateName = parsed.companyName || parsed.name;
  if (candidateName) {
    const customer = await db.customer.findFirst({
      where: { name: candidateName },
      select: { id: true },
    });
    if (customer) return { customerId: customer.id, contactId: null };
    const all = await db.customer.findMany({
      where: { active: true },
      select: { id: true, name: true, active: true },
    });
    const near = findNearNameMatches(all, candidateName);
    if (near.length === 1) return { customerId: near[0]?.id as string, contactId: null };
  }
  return { customerId: null, contactId: null };
}

function manilaYear(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, year: "numeric" }).format(d));
}

const leadSelect = { id: true, number: true, status: true } as const;

export interface LeadIntakeResult {
  lead: { id: string; number: string; status: string };
  duplicate: boolean;
}

/**
 * Receive one website lead. Returns the created record, or the existing
 * record with duplicate: true when the same Idempotency-Key was already
 * received (the permanent record dedupe behind the guard's 24 h transport
 * replay). Throws ApiError(400, "validation", …, fields) on bad input.
 */
export async function createLeadFromApi(
  body: unknown,
  actor: ApiActor,
  opts: { idempotencyKey: string; now?: Date },
): Promise<LeadIntakeResult> {
  const fields: Fields = {};
  const parsed = parseLeadIntake(body, fields);
  if (!parsed) {
    throw new ApiError(400, "validation", "The lead could not be accepted.", fields);
  }
  const dedupeKey = opts.idempotencyKey;

  const existing = await db.lead.findUnique({ where: { dedupeKey }, select: leadSelect });
  if (existing) return { lead: existing, duplicate: true };

  const now = opts.now ?? new Date();
  const { settings } = await getSettingsSnapshot();
  const year = manilaYear(now);
  const match = await proposeLeadMatch(parsed);
  await ensureSeries(db, "LEAD", year, settings.numbering.lead);

  let created: { id: string; number: string; status: string } | null = null;
  let madeByMe = false;
  try {
    await db.$transaction(async (tx) => {
      const raced = await tx.lead.findUnique({ where: { dedupeKey }, select: leadSelect });
      if (raced) {
        created = raced;
        return;
      }
      const number = await allocateDocNumber(tx, "LEAD", year, settings.numbering.lead);
      const recentSame = parsed.email
        ? await tx.lead.count({
            where: {
              email: parsed.email,
              submissionType: parsed.submissionType,
              createdAt: { gte: new Date(now.getTime() - LEAD_DUPLICATE_WINDOW_MS) },
            },
          })
        : 0;
      const lead = await tx.lead.create({
        data: {
          number,
          submissionType: parsed.submissionType,
          name: parsed.name,
          email: parsed.email,
          phone: parsed.phone,
          companyName: parsed.companyName,
          position: parsed.position,
          businessType: parsed.businessType,
          procurementType: parsed.procurementType,
          businessAddress: parsed.businessAddress,
          tin: parsed.tin,
          buyerReference: parsed.buyerReference,
          location: parsed.location,
          targetDate: parsed.targetDate,
          budgetRange: parsed.budgetRange,
          inquiryType: parsed.inquiryType,
          message: parsed.message,
          requirementCount: parsed.requirementCount,
          attachmentName: parsed.attachmentName,
          attachmentType: parsed.attachmentType,
          attachmentSizeKb: parsed.attachmentSizeKb,
          agreementAcceptedAt: parsed.agreementAcceptedAt,
          agreementPolicyVersions: parsed.agreementPolicyVersions,
          sourceSurface: parsed.sourceSurface,
          sourceUrl: parsed.sourceUrl,
          submitterIp: parsed.submitterIp,
          userAgent: parsed.userAgent,
          payloadJson: parsed.payload as Prisma.InputJsonValue,
          antiSpamJson: parsed.antiSpamJson === null ? Prisma.DbNull : (parsed.antiSpamJson as Prisma.InputJsonValue),
          antiSpamState: parsed.antiSpamState,
          dedupeKey,
          possibleDuplicate: recentSame > 0,
          matchedCustomerId: match.customerId,
          matchedContactId: match.contactId,
        },
        select: leadSelect,
      });
      await tx.leadStatusEvent.create({
        data: { leadId: lead.id, status: "RECEIVED", byUserId: actor.id },
      });
      await writeAudit(tx, {
        userId: actor.id,
        entityType: "Lead",
        entityId: lead.id,
        action: "create",
        after: {
          number: lead.number,
          status: "RECEIVED",
          submissionType: parsed.submissionType,
          sourceSurface: parsed.sourceSurface,
          antiSpamState: parsed.antiSpamState,
          turnstileTokenPresent: parsed.turnstileTokenPresent,
          possibleDuplicate: recentSame > 0,
          matchedCustomerId: match.customerId,
          matchedContactId: match.contactId,
        },
        diff: false,
      });
      created = lead;
      madeByMe = true;
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // Lost a race on the dedupe key: the winning record is the answer.
    const winner = await db.lead.findUnique({ where: { dedupeKey }, select: leadSelect });
    if (!winner) throw e;
    return { lead: winner, duplicate: true };
  }
  if (!created) throw new ApiError(500, "internal", "Something went wrong.");
  return { lead: created, duplicate: !madeByMe };
}
