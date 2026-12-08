import type { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/guard";
import { apiOk } from "@/lib/api/http";
import { getStoreCatalogFeed, parseSyncLimit } from "@/lib/store-catalogue/sync-feed";

export const dynamic = "force-dynamic";

/**
 * Store catalogue sync feed (sync plan §3.1): the website pulls the
 * store catalogue from the ERP into its own cache on a schedule and
 * renders only from that cache. Bearer key with the dedicated
 * `store:read` scope, guard permission `view`, the guard's per-key read
 * limit (120/min). `since` absent = full sync (exactly the served set);
 * `since` = a cursor from a previous response = incremental sync
 * (changes + tombstones since that position). A cursor that can no
 * longer be honoured exactly — stale, unparseable, ahead of the head,
 * from a previous epoch, or refused by the epoch witness — is 409
 * `cursor_expired`; the caller's recovery is a full sync. No
 * Idempotency-Key is read or honoured: the endpoint is a pure read over
 * served data.
 */
export function GET(req: NextRequest) {
  return withApi(req, { scope: "store:read", permission: "view" }, async () => {
    const result = await getStoreCatalogFeed({
      since: req.nextUrl.searchParams.get("since"),
      limit: parseSyncLimit(req.nextUrl.searchParams.get("limit")),
    });
    if (result.type === "cursor_expired") {
      throw new ApiError(
        409,
        "cursor_expired",
        "That sync cursor can no longer be honoured. Run a full sync.",
      );
    }
    return apiOk(result.data);
  });
}
