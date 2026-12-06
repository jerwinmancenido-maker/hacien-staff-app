import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/guard";
import { getLeadTracking } from "@/lib/leads/tracking";

export const dynamic = "force-dynamic";

/**
 * Website lead tracking read (connect-direct plan §2.2, PR 3): the website's
 * track() polls this with the reference number from the submission response.
 * Scope leads:read, guard permission view. The body is the website's
 * contract at top level — exactly { referenceNumber, status, receivedAt },
 * an allowlist: nothing else about the lead is ever serialized here. An
 * unknown or malformed reference is the same 404 either way.
 */
export function GET(req: NextRequest, ctx: { params: Promise<{ referenceNumber: string }> }) {
  return withApi(req, { scope: "leads:read", permission: "view" }, async () => {
    const { referenceNumber } = await ctx.params;
    const tracking = await getLeadTracking(referenceNumber);
    if (!tracking) throw new ApiError(404, "not_found", "Lead not found.");
    return NextResponse.json(tracking);
  });
}
