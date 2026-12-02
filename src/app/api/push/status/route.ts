import { getCurrentUser } from "@/lib/auth/current-user";
import { hasLivePushSubscription } from "@/lib/services/push";

export const dynamic = "force-dynamic";

/**
 * GET /api/push/status?endpoint=… — whether the signed-in user has a
 * live phone-alerts row for THIS device's endpoint (Phase 3 fix round
 * F3). The bell-panel toggle reconciles its on/off state with this
 * read: the browser's own subscription cannot say whose opt-in is
 * live on a shared device, and a row revoked server-side must read
 * as off even while the browser subscription still validates
 * locally. Session-gated like every notifications API; the user id
 * comes from the session, never from the request.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const endpoint = new URL(request.url).searchParams.get("endpoint");
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 512) {
    return Response.json({ ok: false, message: "That subscription was not valid." }, { status: 400 });
  }
  const subscribed = await hasLivePushSubscription(user.id, endpoint);
  return Response.json({ ok: true, subscribed });
}
