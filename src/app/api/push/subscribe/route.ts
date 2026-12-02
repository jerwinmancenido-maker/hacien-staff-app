import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { savePushSubscription } from "@/lib/services/push";

export const dynamic = "force-dynamic";

// Phone-alerts opt-in (Phase 3 P3-E, #64). The user id always comes
// from the session — a request can only ever change the signed-in
// user's own subscription. Only the endpoint and the two push keys
// are accepted, bounded to the column sizes; the payload rules live
// in the push service, not here. (This app has no DELETE routes by
// rule — turning off is a POST to /api/push/unsubscribe.)

function validEndpoint(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > 512) return false;
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
}

function validKey(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 191;
}

/** POST /api/push/subscribe { endpoint, keys: { p256dh, auth } } — turn phone alerts ON for this device. */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const endpoint = body?.endpoint;
  const keys = (body?.keys ?? {}) as { p256dh?: unknown; auth?: unknown };
  if (!validEndpoint(endpoint) || !validKey(keys.p256dh) || !validKey(keys.auth)) {
    return Response.json({ ok: false, message: "That subscription was not valid." }, { status: 400 });
  }
  await savePushSubscription(user.id, { endpoint, p256dh: keys.p256dh, auth: keys.auth });
  return Response.json({ ok: true });
}
