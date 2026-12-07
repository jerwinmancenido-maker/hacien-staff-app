import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/guard";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { createLeadFromApi, LEAD_IDEMPOTENCY_EXCLUDE_PATHS } from "@/lib/leads/intake";

export const dynamic = "force-dynamic";

/**
 * Website leads intake (connect-direct plan, PR 2): the website posts every
 * chat/form lead here, at the exact URL shape it already uses against the
 * retired gateway — only its base URL moved. Scope leads:write, the API bot
 * guard permission edit_data, transport idempotency required.
 *
 * The success body is the website's existing contract and is deliberately
 * NOT the { ok, data } envelope: { referenceNumber, tracking: { status },
 * duplicate } at top level (201 new, 200 when the record dedupe answers).
 * Errors keep the standard envelope. The guard stores and replays this
 * handler's response verbatim, so an idempotent retry returns the same
 * reference number.
 */
export function POST(req: NextRequest) {
  return withApi(
    req,
    {
      scope: "leads:write",
      permission: "edit_data",
      idempotency: "required",
      // The sender rebuilds per-attempt values under a stable Idempotency-Key
      // (fresh Turnstile token, re-minted anti-spam block, changed ip, fresh
      // submittedAt stamp); the guard's body comparison ignores exactly
      // those paths — see LEAD_IDEMPOTENCY_EXCLUDE_PATHS in the intake.
      idempotencyExcludePaths: LEAD_IDEMPOTENCY_EXCLUDE_PATHS,
    },
    async (ctx) => {
      // The guard has already rejected a missing/malformed key; the record
      // dedupe needs the value itself, which the guard ctx does not carry.
      const idempotencyKey = parseIdempotencyKey(req.headers.get("idempotency-key"));
      if (!idempotencyKey) throw new ApiError(400, "idempotency_key_required", "Idempotency-Key header is required.");
      const result = await createLeadFromApi(ctx.body, ctx.user, { idempotencyKey });
      return NextResponse.json(
        {
          referenceNumber: result.lead.number,
          tracking: { status: result.lead.status },
          duplicate: result.duplicate,
        },
        { status: result.duplicate ? 200 : 201 },
      );
    },
  );
}
