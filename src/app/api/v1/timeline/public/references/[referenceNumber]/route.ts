import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/guard";
import { getLeadTimeline } from "@/lib/leads/tracking";

export const dynamic = "force-dynamic";

/**
 * Website lead timeline read (connect-direct plan §2.2, PR 3): the website's
 * timeline renders progress dots from event DATES only. Scope leads:read,
 * guard permission view. The body is exactly { events: [{ occurredAt }] } —
 * no status names, no actor, no note text — projected from the lead's
 * LeadStatusEvent rows and nothing else. Unknown or malformed reference →
 * the same 404 as the tracking read.
 */
export function GET(req: NextRequest, ctx: { params: Promise<{ referenceNumber: string }> }) {
  return withApi(req, { scope: "leads:read", permission: "view" }, async () => {
    const { referenceNumber } = await ctx.params;
    const timeline = await getLeadTimeline(referenceNumber);
    if (!timeline) throw new ApiError(404, "not_found", "Lead not found.");
    return NextResponse.json(timeline);
  });
}
