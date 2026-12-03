// Order-status texts (Q16, S-95), built on the Q15 messaging base.
// Sender ID is the UniSMS sender ID (UNISMS_SENDER_ID, default "Hacien ITS").
// Templates are status only — never promotional,
// never amounts, balances, 2307, URLs or links. Body carries first name and
// SO number only, per the owner's approved wording.
//
// Gating, in order — a text is sent only if ALL pass:
//   1. Settings messaging.orderTextsEnabled is on (Default chosen: OFF until
//      UniSMS keys, the UniSMS DPA + DB location, and the approved sender ID
//      are confirmed — see the PR description).
//   2. The template for this kind is on in the same settings.
//   3. The customer's "Order text updates" switch is on (on by default).
//   4. A valid Philippine mobile is on file.
//   5. This exact event has not been claimed/sent before (OrderTextSent).
// Dedup is CLAIM-FIRST (finding 1651): the OrderTextSent row is created
// BEFORE any provider call and the eventKey unique constraint decides —
// two concurrent triggers for the same event cannot both send; the loser
// resolves to "already sent" without sending. Claim lifecycle, held in
// the row's `state` column (this app never hard-deletes, so a claim is
// released by state, not by removing the row):
//   claimed → (send ok) → sent        — terminal, blocks forever
//   claimed → (send failed/threw) → released — a retry may claim again
//   claimed → (claim older than ORDER_TEXT_CLAIM_TTL_MS) → taken over:
//     the claiming process died mid-send; the conditional update below
//     lets exactly one retry take the claim over.
// A send here NEVER throws: a
// failure is returned, so a caller must never let it roll back the order,
// delivery or payment that triggered it. Callers must call this AFTER the
// main record's transaction commits.

import { db, isUniqueViolation } from "@/lib/db";
import { normalizePhMobile } from "./phone";
import { sendMessage, type SendResult } from "./send";
import type { Settings } from "@/lib/settings/schema";

export type OrderTextKind = "confirmed" | "delivered" | "payment";

export type OrderTextSettings = Settings["messaging"];

export type OrderTextRecipient = {
  customerName: string;
  /** Customer's order-text switch. */
  orderTextUpdates: boolean;
  /** SO contact name first, else main contact name, else customer name. */
  contactName: string | null;
  /** SO contact phone first, else main contact phone. */
  contactPhone: string | null;
};

export type OrderTextInput = {
  kind: OrderTextKind;
  salesOrderNumber: string;
  salesOrderId: string;
  /** confirmed: SO id; delivered: delivery id; payment: collection id. */
  sourceId: string;
  recipient: OrderTextRecipient;
  sentById?: string;
};

export type OrderTextOutcome =
  | { status: "sent"; logId: string }
  | { status: "skipped"; reason: string }
  | { status: "not_sent"; reason: string; logId: string }
  | { status: "failed"; reason: string; logId?: string };

/** First token of a name, or "there" when nothing usable is on file. */
export function firstName(name: string | null | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first ? first : "there";
}

/** Owner-approved templates (Nov 4, 2026). First name + SO number only. */
export function orderTextBody(kind: OrderTextKind, first: string, soNumber: string): string {
  if (kind === "confirmed") return `Hi ${first}, your order ${soNumber} is confirmed. Thank you!`;
  if (kind === "delivered") return `Hi ${first}, your order ${soNumber} has been delivered. Thank you!`;
  return `Hi ${first}, we received payment for your order ${soNumber}. Thank you!`;
}

export function orderTextEventKey(kind: OrderTextKind, sourceId: string): string {
  return `${kind}:${sourceId}`;
}

function templateEnabled(kind: OrderTextKind, settings: OrderTextSettings): boolean {
  if (kind === "confirmed") return settings.orderConfirmed;
  if (kind === "delivered") return settings.orderDelivered;
  return settings.orderPayment;
}

/** How long a claim may sit in `claimed` before a retry may take it over. */
export const ORDER_TEXT_CLAIM_TTL_MS = 10 * 60 * 1000;

export type OrderTextDedupStore = {
  /**
   * Atomically claim an event before sending. Resolves true only for the
   * one caller that holds the claim; false when the event is already
   * claimed (live claim) or sent. Non-unique errors are thrown, so a
   * broken store fails the attempt WITHOUT sending (never a duplicate).
   */
  claim(input: { eventKey: string; kind: OrderTextKind; salesOrderId: string; sourceId: string }): Promise<boolean>;
  /** Mark a held claim as sent after a successful provider send. */
  confirm(eventKey: string): Promise<void>;
  /** Release a held claim after a failed send, so a retry can send. */
  release(eventKey: string): Promise<void>;
};

export const prismaOrderTextDedup: OrderTextDedupStore = {
  async claim(input) {
    try {
      await db.orderTextSent.create({ data: { ...input, state: "claimed" } });
      return true;
    } catch (e) {
      // Unique-key race lost: a row for this event already exists.
      if (!isUniqueViolation(e)) throw e;
    }
    // Win only by atomically taking over a released claim, or a claim
    // whose owner died mid-send (older than the TTL). The conditional
    // update is the decision point: exactly one concurrent takeover
    // affects the row, the rest see count 0.
    const taken = await db.orderTextSent.updateMany({
      where: {
        eventKey: input.eventKey,
        OR: [
          { state: "released" },
          { state: "claimed", createdAt: { lt: new Date(Date.now() - ORDER_TEXT_CLAIM_TTL_MS) } },
        ],
      },
      data: {
        state: "claimed",
        createdAt: new Date(),
        kind: input.kind,
        salesOrderId: input.salesOrderId,
        sourceId: input.sourceId,
      },
    });
    return taken.count === 1;
  },
  async confirm(eventKey) {
    await db.orderTextSent.updateMany({ where: { eventKey, state: "claimed" }, data: { state: "sent" } });
  },
  async release(eventKey) {
    await db.orderTextSent.updateMany({ where: { eventKey, state: "claimed" }, data: { state: "released" } });
  },
};

export type OrderTextDeps = {
  settings: OrderTextSettings;
  /** Injected in tests; production uses sendMessage from the Q15 base. */
  send?: (input: { to: string; body: string; sentById?: string }) => Promise<SendResult>;
  dedup?: OrderTextDedupStore;
};

/** Send one order-status text, or skip without throwing. Never throws. */
export async function sendOrderText(input: OrderTextInput, deps: OrderTextDeps): Promise<OrderTextOutcome> {
  const eventKey = orderTextEventKey(input.kind, input.sourceId);
  const dedup = deps.dedup ?? prismaOrderTextDedup;
  let claimed = false;
  try {
    if (!deps.settings.orderTextsEnabled) return { status: "skipped", reason: "Order texts are off." };
    if (!templateEnabled(input.kind, deps.settings)) {
      return { status: "skipped", reason: "This order text template is off." };
    }
    if (!input.recipient.orderTextUpdates) {
      return { status: "skipped", reason: "Customer has order text updates off." };
    }
    const mobile = normalizePhMobile(input.recipient.contactPhone ?? "");
    if (!mobile) return { status: "skipped", reason: "No valid Philippine mobile on file." };
    // Claim FIRST, before any provider call: the unique constraint is the
    // single decision point, so concurrent triggers cannot both send.
    claimed = await dedup.claim({ eventKey, kind: input.kind, salesOrderId: input.salesOrderId, sourceId: input.sourceId });
    if (!claimed) {
      return { status: "skipped", reason: "This order text was already sent." };
    }
    const first = firstName(input.recipient.contactName ?? input.recipient.customerName);
    const body = orderTextBody(input.kind, first, input.salesOrderNumber);
    const send = deps.send ?? ((args) => sendMessage({ channel: "sms", ...args }));
    const result = await send({ to: mobile, body, sentById: input.sentById });
    if (!result.ok) {
      // Release the claim: an Admin retry from the send log stays possible.
      await releaseClaim(dedup, eventKey);
      claimed = false;
      return { status: result.status, reason: result.error, logId: result.logId };
    }
    // Success: mark the claim sent. Best-effort — if this update fails
    // the row stays "claimed", which still blocks any duplicate send;
    // a claim is NEVER released after a successful send.
    try {
      await dedup.confirm(eventKey);
    } catch {
      // Left as "claimed": duplicates stay blocked, which is the safe side.
    }
    return { status: "sent", logId: result.logId };
  } catch (e) {
    // A text failure must never roll back the order / delivery / payment.
    // If we hold a claim, release it so a retry is not blocked forever.
    if (claimed) await releaseClaim(dedup, eventKey);
    return { status: "failed", reason: e instanceof Error ? e.message : "Order text failed." };
  }
}

/** Best-effort claim release: a release failure must never mask the send outcome. */
async function releaseClaim(dedup: OrderTextDedupStore, eventKey: string): Promise<void> {
  try {
    await dedup.release(eventKey);
  } catch {
    // The claim then sits in "claimed" until the TTL takeover lets a
    // retry through; the send outcome decided above is what the caller
    // must see either way.
  }
}
