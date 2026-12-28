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
//    the fields landing in narrower columns cap at those widths instead
//    (sourceSurface 40, submitterIp 64, attachmentType 191,
//    agreementAcceptedAt 64) — an over-cap value is a fields-map 400,
//    never a DB-width 500;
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

/**
 * The idempotency body comparison for this route ignores these paths
 * (guard opt-in, passed by the submissions route). The website derives
 * its Idempotency-Key from the submission's stable content but rebuilds
 * the envelope per attempt: a Turnstile token is single-use, the
 * anti-spam block is re-minted (its verifiedAt stamp), the submitter ip
 * can change between networks, and the payload carries a fresh
 * submittedAt stamp. Excluding exactly those paths — the volatile values
 * themselves, not the blocks carrying them, so the anti-spam outcome
 * (passed/source) and the form type still count — makes a volatile-only
 * retry replay instead of conflicting; every other field still counts.
 */
export const LEAD_IDEMPOTENCY_EXCLUDE_PATHS = [
  "turnstileToken",
  "antiSpamVerification.verifiedAt",
  "submitterContext.ip",
  "payload.submittedAt",
] as const;

/** Soft-duplicate window: a second key with the same email + type inside
 *  24 h is flagged, never refused (plan §2.1; leads-local constant). */
export const LEAD_DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

const STANDARD_CAP = 600;
const LONG_CAP = 4000;
const EMAIL_CAP = 254;
/** Signed-Int column domain (requirementCount, attachmentSizeKb). */
const INT32_MAX = 2_147_483_647;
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

/** First non-empty raw value of a fallback chain, with the key + label of
 * the WINNING field. Fallback validation is lazy: only the winner is
 * capped, so an over-cap value sitting in an unused fallback cannot
 * refuse a lead whose winning value is valid. */
function firstNonEmptyRaw(
  entries: ReadonlyArray<{ key: string; label: string; value: unknown }>,
): { key: string; label: string; value: string } {
  for (const e of entries) {
    const s = optString(e.value);
    if (s) return { key: e.key, label: e.label, value: s };
  }
  const first = entries[0];
  return { key: first?.key ?? "", label: first?.label ?? "", value: "" };
}

/**
 * Bare-placeholder matcher for the message chain (LEAD-2026-000023): the
 * website's chat model can emit a sentinel token (its stored `need` was
 * literally "<UNKNOWN>") instead of the customer's words, and every
 * website gate passed it because the value is a non-empty string. The
 * match is deliberately conservative — the WHOLE trimmed value must be
 * one known placeholder word, bare or wrapped in a single pair of angle
 * brackets — so a real sentence that merely contains the word "unknown"
 * is never touched.
 */
const PLACEHOLDER_WORDS: ReadonlySet<string> = new Set([
  "unknown",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "missing",
  "tbd",
  "not provided",
  "not specified",
  "not given",
  "placeholder",
]);

export function isBarePlaceholderMessage(value: string): boolean {
  // Trailing punctuation is normalized on both sides of the bracket
  // strip: "<UNKNOWN>.", "<unknown.>" and "N/A!" are the same sentinel
  // as "<UNKNOWN>" / "N/A" — one stray character must not defeat the
  // match (the Website lane's guard review, M1: the original bug was
  // itself one unguarded value away from slipping through again).
  let v = value.trim().toLowerCase().replace(/[.!?]+$/, "");
  if (!v) return false;
  if (v.startsWith("<") && v.endsWith(">")) v = v.slice(1, -1).trim().replace(/[.!?]+$/, "");
  return PLACEHOLDER_WORDS.has(v);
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
  /** True when the message chain held only bare placeholder text: the
   *  stored message is "" and this flag carries the anomaly to staff. */
  messagePlaceholder: boolean;
  requirementCount: number | null;
  attachmentName: string | null;
  attachmentType: string | null;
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
  const sourceSurface = capped(fields, "sourceSurface", root.sourceSurface, 40, "Source") || "WEBSITE";
  const sourceUrl = capped(fields, "sourceUrl", root.sourceUrl, LONG_CAP, "Source URL");
  const submitterIp = capped(fields, "submitterIp", submitter?.ip, 64, "Submitter IP");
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

  const companyWin = firstNonEmptyRaw([
    { key: "company", label: "Company", value: payload.company },
    { key: "companyName", label: "Company", value: payload.companyName },
    { key: "organizationName", label: "Company", value: payload.organizationName },
  ]);
  const companyName = capped(fields, companyWin.key, companyWin.value, STANDARD_CAP, companyWin.label);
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

  const messageChain = [
    { key: "message", label: "Message", value: payload.message },
    { key: "notes", label: "Notes", value: payload.notes },
    { key: "need", label: "Need", value: payload.need },
    { key: "details", label: "Details", value: payload.details },
  ];
  let messageWin = firstNonEmptyRaw(messageChain);
  let messagePlaceholder = false;
  if (messageWin.value && isBarePlaceholderMessage(messageWin.value)) {
    // The winning value is a bare placeholder, not the customer's words:
    // placeholders never win the chain. Fall through to the first real
    // value that can actually be stored (an over-cap value cannot win
    // either — capping it would refuse a lead the placeholder already
    // proved acceptable); if none exists the message is stored EMPTY
    // and the flag carries the anomaly (the lead is still accepted —
    // never lose a lead — and payloadJson keeps the placeholder
    // verbatim as evidence).
    const realChain = messageChain.filter((e) => {
      const v = optString(e.value);
      return v !== "" && v.length <= LONG_CAP && !isBarePlaceholderMessage(v);
    });
    messagePlaceholder = realChain.length === 0;
    messageWin =
      realChain.length > 0
        ? firstNonEmptyRaw(realChain)
        : { key: messageWin.key, label: messageWin.label, value: "" };
  }
  const message = capped(fields, messageWin.key, messageWin.value, LONG_CAP, messageWin.label);

  let requirementCount: number | null = null;
  if (typeof payload.requirementCount === "number" && Number.isInteger(payload.requirementCount)) {
    if (payload.requirementCount < 0 || payload.requirementCount > INT32_MAX) {
      fields.requirementCount = "Requirement count is out of range.";
    } else {
      requirementCount = payload.requirementCount;
    }
  } else if (Array.isArray(payload.requirementBlocks)) {
    requirementCount = payload.requirementBlocks.length;
  }

  const attachmentName =
    capped(fields, "attachmentName", payload.attachmentName, STANDARD_CAP, "Attachment name") || null;
  const attachmentType =
    capped(fields, "attachmentType", payload.attachmentType, 191, "Attachment type") || null;
  let attachmentSizeKb: number | null = null;
  if (typeof payload.attachmentSizeKb === "number" && Number.isFinite(payload.attachmentSizeKb)) {
    const rounded = Math.round(payload.attachmentSizeKb);
    if (rounded < 0 || rounded > INT32_MAX) {
      fields.attachmentSizeKb = "Attachment size is out of range.";
    } else {
      attachmentSizeKb = rounded;
    }
  }
  const agreementAcceptedAt =
    capped(fields, "agreementAcceptedAt", payload.agreementAcceptedAt, 64, "Agreement accepted at") || null;
  const agreementPolicyVersions =
    capped(fields, "agreementPolicyVersions", payload.agreementPolicyVersions, LONG_CAP, "Agreement policy versions") || null;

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
    messagePlaceholder,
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
  const none = { customerId: null, contactId: null };

  // The store pattern's byContact, verbatim in discipline: only live,
  // customer-linked contacts count, in a deterministic order (main
  // contact first, then oldest), and the step proposes only when every
  // matching contact belongs to ONE distinct customer. An ambiguous
  // step proposes nothing and the cascade FALLS THROUGH to the next
  // step — exactly as proposeMatch behaves (its byContact returns null
  // unless exactly one distinct customer matches).
  async function byContact(
    where: Prisma.ContactWhereInput,
  ): Promise<{ customerId: string | null; contactId: string | null } | null> {
    const contacts = await db.contact.findMany({
      where: { ...where, customerId: { not: null }, active: true, archivedAt: null },
      orderBy: [{ isMain: "desc" }, { createdAt: "asc" }],
      take: 10,
      select: { id: true, customerId: true },
    });
    if (contacts.length === 0) return null;
    const customerIds = [...new Set(contacts.map((c) => c.customerId))];
    if (customerIds.length !== 1) return null;
    const onlyCustomerId = customerIds[0];
    if (!onlyCustomerId) return null;
    const contact = contacts.find((c) => c.customerId === onlyCustomerId);
    return contact ? { customerId: onlyCustomerId, contactId: contact.id } : null;
  }

  if (parsed.email) {
    const hit = await byContact({ email: parsed.email });
    if (hit) return hit;
  }
  if (parsed.phone) {
    const hit = await byContact({ phone: parsed.phone });
    if (hit) return hit;
  }
  const candidateName = parsed.companyName || parsed.name;
  if (candidateName) {
    const named = await db.customer.findMany({
      where: { name: candidateName, active: true, archivedAt: null },
      take: 2,
      select: { id: true },
    });
    if (named.length === 1) return { customerId: named[0]?.id as string, contactId: null };
    const all = await db.customer.findMany({
      where: { active: true, archivedAt: null },
      select: { id: true, name: true, active: true },
    });
    const near = findNearNameMatches(all, candidateName);
    if (near.length === 1) return { customerId: near[0]?.id as string, contactId: null };
  }
  return none;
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
  const dedupeKey = opts.idempotencyKey;

  // The permanent record dedupe answers BEFORE validation: a re-post of
  // an already-received key (after the guard's 24 h transport window)
  // returns the original record even if the payload would fail today's
  // validation — the key, not the body, is the dedupe contract.
  const existing = await db.lead.findUnique({ where: { dedupeKey }, select: leadSelect });
  if (existing) return { lead: existing, duplicate: true };

  const fields: Fields = {};
  const parsed = parseLeadIntake(body, fields);
  if (!parsed) {
    throw new ApiError(400, "validation", "The lead could not be accepted.", fields);
  }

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
          messagePlaceholder: parsed.messagePlaceholder,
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
        select: { ...leadSelect, createdAt: true },
      });
      // The receipt event carries the lead's own createdAt, so the
      // timeline's first event and the track read's receivedAt (the same
      // column) are one instant, not two DB-clock reads a beat apart.
      await tx.leadStatusEvent.create({
        data: { leadId: lead.id, status: "RECEIVED", at: lead.createdAt, byUserId: actor.id },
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
          messagePlaceholder: parsed.messagePlaceholder,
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
